// The app's window as a channel (docs/decisions/v1-app.md › 6): the person types in it, hubnx Agent answers in it, cards
// are answered there with buttons, and what was said on another channel shows there too. It runs in the core's
// process; the window reaches it through the app (`app/core/`), which passes `say`, `answer` and the events along.

import { randomBytes } from "node:crypto";
import type { UserPart } from "../../models/index.ts";
import type { AskedCard, PersonAnswer } from "../../agent/guard.ts";
import { readAttachments, type Attachment } from "../attachments.ts";
import { saveAttachments, type SavedAttachment } from "../saved-attachments.ts";
import { appChannelName, type Asking, type CardOutcome, type Channel, type IncomingMessage, type MessageOutcome, type Receipt, type SaidElsewhere, type TellExtras } from "../channel.ts";
import { threadFile, type CardView, type ThreadEntry } from "./thread.ts";

/**
 * What the window is sent as it happens: a new entry, or one that changed (a card answered, then settled), by its id;
 * or the reply as it's being written (`draft`, null when it's over), which is never kept.
 */
export type WindowEvent = { readonly type: "entry"; readonly entry: ThreadEntry } | { readonly type: "draft"; readonly text: string | null };

/** A card's buttons, as the window sends the person's choice. */
export type CardChoice = PersonAnswer;
/** What a waiting card offers beyond a yes and a no, kept to check the window's answer against. */
type Offers = { readonly offerAlways: string | null; readonly editable?: boolean; readonly offerDraft?: boolean; readonly offerReason?: boolean; readonly batch?: readonly string[] };

/** A choice the window sent, checked: a known answer, offered by this card, never a malformed one taken as anything. */
function choiceOffered(choice: unknown, card: Offers): choice is CardChoice {
  if (choice === "yes_once" || choice === "no") return true;
  // A batch's ticked items: some of its own, at least one, never another card's.
  const picked = choice as { kind?: unknown; callIds?: unknown } | null;
  if (typeof picked === "object" && picked !== null && picked.kind === "chosen") return card.batch !== undefined && Array.isArray(picked.callIds) && picked.callIds.length > 0 && picked.callIds.every((id) => typeof id === "string" && card.batch!.includes(id));
  if (choice === "yes_always") return card.offerAlways !== null;
  if (choice === "draft") return card.offerDraft === true;
  const edited = choice as { kind?: unknown; content?: unknown } | null;
  return card.editable === true && typeof edited === "object" && edited !== null && edited.kind === "yes_edited" && typeof edited.content === "string" && edited.content.trim() !== "" && edited.content.length <= 100_000;
}

/** The longest reason kept with a no: a sentence or two, never a pasted page. */
const longestReason = 300;

/** A reason the window sent, as kept: one line, trimmed, at most `longestReason` characters; null when there's none. */
function reasonGiven(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  const line = Array.from(reason.replace(/\s+/g, " ").trim());
  if (line.length === 0) return null;
  return line.length > longestReason ? `${line.slice(0, longestReason - 1).join("")}…` : line.join("");
}

export type AppChannelOptions = {
  readonly dataFolder: string;
  /** Where the files the person sends are kept (the files folder), and the zone that dates their folder. */
  readonly attachments: { readonly toolsFolder: string; readonly timeZone: string };
  readonly onMessage: (message: IncomingMessage) => Promise<MessageOutcome>;
  /** To the window, if one is open; the thread file keeps everything for the next one. */
  readonly onEvent: (event: WindowEvent) => void;
  /** A thread entry that couldn't be written: said, never dropped silently. */
  readonly onProblem: (text: string) => void;
  readonly now?: () => Date;
};

export function appChannel(options: AppChannelOptions) {
  const now = options.now ?? (() => new Date());
  const thread = threadFile(options.dataFolder);
  // `shownElsewhere`: other channels show it too, so an answer here says "answered in the app".
  const waiting = new Map<string, { readonly callId: string; readonly offers: Offers; readonly shownElsewhere: boolean; end(how: CardOutcome, answeredOn: string | null, answer?: PersonAnswer): void }>();
  // Each waiting card by its ask's id, for an answer given on another channel (telegram 2); gone when it ends (telegram 11).
  const byAsk = new Map<string, string>();
  // Cards whose outcome is still to come, by their tool call, for `settleCard`: one answered yes (it ran or failed)
  // or one withdrawn (a stop, or its deadline: "no answer by …").
  const settling = new Map<string, { readonly entry: Extract<ThreadEntry, { kind: "card" }>; readonly running: boolean }>();
  // A no's reason, by the card's tool call, until the guard takes it (`noReason`).
  const reasons = new Map<string, string>();
  let stopping = false;
  const newId = () => randomBytes(9).toString("base64url");

  /**
   * Shown, then kept (a window that opens later reads it from the file). Shown first, in the order things happen:
   * a card withdrawn while it was being saved must reach the window after the card itself.
   */
  async function add(entry: ThreadEntry): Promise<void> {
    options.onEvent({ type: "entry", entry });
    try {
      await thread.append(entry.kind === "card" ? { kind: "card", id: entry.id, at: entry.at, card: entry.card } : entry);
    } catch (error) {
      options.onProblem(`The window's thread couldn't be saved (${error instanceof Error ? error.message : "it failed"}); it shows, but won't be there after a restart.`);
    }
  }

  const message = (by: "person" | "surehand", text: string, via: string | null, receipt?: Receipt, attachments: readonly SavedAttachment[] = []): ThreadEntry => ({
    kind: "message",
    id: newId(),
    at: now().toISOString(),
    by,
    text,
    via,
    ...(receipt ? { receipt } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
  });

  /** A card's outcome, shown and kept. */
  function settle(entry: Extract<ThreadEntry, { kind: "card" }>, outcome: CardOutcome): void {
    void thread.append({ kind: "card_ended", id: entry.id, at: now().toISOString(), ended: outcome, ...(entry.answeredOn ? { answeredOn: entry.answeredOn } : {}) }).catch(() => options.onProblem("A card's answer couldn't be saved to the window's thread."));
    options.onEvent({ type: "entry", entry: { ...entry, ended: outcome } });
  }

  async function tell(markdown: string, extras?: TellExtras): Promise<void> {
    // The window makes no sound of its own: the app's notification for a waiting card is the app's (app/electron/).
    await add(message("surehand", markdown, null, extras?.receipt));
  }

  async function askPerson(card: AskedCard, signal: AbortSignal, asking?: Asking): Promise<PersonAnswer> {
    if (stopping) throw new Error("hubnx Agent is closing, so nobody can be asked");
    // A reason belongs to the card it was written on: one left from an earlier card for this call (never taken) must not
    // go with this card's no (the cards review, 4).
    reasons.delete(card.callId);
    const { tool, ...view } = card;
    const shown: CardView = { ...view, ...(tool === "set_schedule" ? { setsSchedule: true } : {}) };
    const asked: Extract<ThreadEntry, { kind: "card" }> = { kind: "card", id: newId(), at: now().toISOString(), card: shown, ended: null };
    return new Promise<PersonAnswer>((resolve) => {
      // `answer`: the person's own, handed back as given (an edited text, a draft), never rebuilt from the outcome.
      const end = (how: CardOutcome, answeredOn: string | null, answer?: PersonAnswer) => {
        if (!waiting.delete(asked.id)) return;
        if (asking) byAsk.delete(asking.askId);
        signal.removeEventListener("abort", withdraw);
        const entry = answeredOn === null ? asked : { ...asked, answeredOn };
        if (how.kind === "running" || how.kind === "withdrawn") settling.set(card.callId, { entry, running: how.kind === "running" });
        settle(entry, how);
        resolve(answer ?? (how.kind === "running" ? (how.always ? "yes_always" : "yes_once") : "no"));
      };
      const withdraw = () => end(stopping ? { kind: "closed" } : { kind: "withdrawn" }, null);
      // Waiting before it's shown, so a tap that comes straight back finds it.
      waiting.set(asked.id, { callId: card.callId, offers: { offerAlways: card.offerAlways, ...(card.editable ? { editable: true } : {}), ...(card.offerDraft ? { offerDraft: true } : {}), ...(card.offerReason ? { offerReason: true } : {}), ...(card.batch ? { batch: card.batch.map((item) => item.callId) } : {}) }, shownElsewhere: (asking?.alsoAskedOn.length ?? 0) > 0, end });
      if (asking) byAsk.set(asking.askId, asked.id);
      signal.addEventListener("abort", withdraw, { once: true });
      void add(asked).then(() => {
        if (signal.aborted) withdraw();
      });
    });
  }

  return {
    name: appChannelName,
    tell,
    askPerson,
    lateBy: (_sentAt: Date) => null,
    async show(said: SaidElsewhere): Promise<void> {
      await add(message(said.by, said.text, said.via, said.receipt));
    },
    /** Shown at once and never kept: a window opened later sees the finished reply, not the draft. */
    draft(text: string | null): void {
      options.onEvent({ type: "draft", text });
    },
    async startedFresh(at: string, switched?: { readonly ai: string; readonly handedOver: boolean }): Promise<void> {
      await add({ kind: "fresh_start", id: newId(), at, ...(switched ? { switched } : {}) });
    },
    /** A line the app itself says in the thread (the restart a security update made). */
    async notice(at: string, text: string): Promise<void> {
      await add({ kind: "notice", id: newId(), at, text });
    },
    answeredElsewhere(askId: string, answer: PersonAnswer, on: string): void {
      const id = byAsk.get(askId);
      byAsk.delete(askId);
      if (id) waiting.get(id)?.end(answer === "no" ? { kind: "said_no" } : { kind: "running", always: answer === "yes_always" }, on, answer);
    },
    settleCard(callId: string, outcome: CardOutcome): void {
      const card = settling.get(callId);
      if (!card) return;
      settling.delete(callId);
      settle(card.entry, outcome);
    },
    async start(): Promise<void> {
      await thread.endCutLine();
    },
    closing(): void {
      stopping = true;
    },
    /**
     * The person typed this in the window, with files if they added any; resolves when its turn has ended. Each file is
     * read for the AI and kept in the files folder; one that can't be taken is said, in one plain line, and the rest go on.
     */
    async say(text: string, files: readonly Attachment[] = []): Promise<void> {
      const trimmed = text.trim();
      if (trimmed === "" && files.length === 0) return;
      const read = await readAttachments(files);
      let saved: SavedAttachment[] = [];
      let notSaved: string | null = null;
      try {
        saved = await saveAttachments({ dataFolder: options.dataFolder, ...options.attachments }, read.taken, now());
      } catch (error) {
        // The AI still has the files in this message; only the copy for later is missing, and the person is told.
        const why = error instanceof Error ? error.message : "hubnx Agent couldn't keep the files";
        console.error(`surehand_attachment_not_saved: ${why}`);
        notSaved = `${why.replace(/\.$/, "")}. They were read for this message, but hubnx Agent can't open them again later.`;
      }
      await add(message("person", trimmed, null, undefined, saved));
      if (read.refusal) await tell(read.refusal);
      if (notSaved) await tell(notSaved);
      // Nothing left to answer: every file was refused and no words came with them.
      if (trimmed === "" && read.parts.length === 0) return;
      const content: UserPart[] = [...(trimmed === "" ? [] : [{ type: "text" as const, text: trimmed }]), ...read.parts];
      const outcome = await options.onMessage({ content, sentAt: now(), edited: false, outsideContent: read.outsideContent });
      if (outcome === "kept_for_restart") await tell("hubnx Agent was closing, so this wasn't answered: send it again once hubnx Agent is running.");
    },
    /**
     * The person pressed one of a card's buttons: false when the card had already ended (or that choice wasn't offered).
     * `reason`: what they wrote with a no ("No, because…"), kept for the guard; ignored with any other answer.
     */
    answer(cardId: string, choice: CardChoice, reason?: unknown): boolean {
      const card = waiting.get(cardId);
      // Checked here, at the edge: what the window sends is data, and an unknown answer must never count as a no.
      if (!card || !choiceOffered(choice, card.offers)) return false;
      // Only where the card offered one: a window that sends a reason with another card's no is ignored.
      const because = choice === "no" && card.offers.offerReason === true ? reasonGiven(reason) : null;
      if (because !== null) reasons.set(card.callId, because);
      card.end(choice === "no" ? { kind: "said_no" } : { kind: "running", always: choice === "yes_always" }, card.shownElsewhere ? appChannelName : null, choice);
      return true;
    },
    noReason(callId: string): string | null {
      const because = reasons.get(callId) ?? null;
      reasons.delete(callId);
      return because;
    },
    /** The thread's latest entries, for a window that just opened. */
    thread: () => thread.latest({ waiting: (id) => waiting.has(id), settling: (id) => [...settling.values()].some((card) => card.entry.id === id) }),
    async stop(): Promise<void> {
      stopping = true;
      // Its turn was stopped first, so this "no" is never recorded as the person's.
      for (const card of [...waiting.values()]) card.end({ kind: "closed" }, null);
      // Running when hubnx Agent closed: its result never came. A withdrawn one stays as it was.
      for (const [callId, card] of [...settling]) {
        settling.delete(callId);
        if (card.running) settle(card.entry, { kind: "may_have_run" });
      }
      await thread.settled();
    },
  };
}

export type AppChannel = ReturnType<typeof appChannel>;
// Checked here, so a change that breaks the contract fails where it's made.
appChannel satisfies (options: AppChannelOptions) => Channel;
