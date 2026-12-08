// The Telegram channel (docs/port/telegram.md): polls the person's own bot from their computer, saves every update
// before anything else, lets through only the paired person's private messages and taps (one check, first), and
// sends replies through an outbox so nothing is lost or sent twice without cause.

import { randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { AskedCard, PersonAnswer } from "../../agent/guard.ts";
import { defaultAssistantName } from "../../running/assistant.ts";
import { cardLines, cardOutcomeWords, receiptOneLine, type AskedAgain, type Asking, type CardOutcome, type Channel, type ChannelMaker, type Delivery, type IncomingMessage, type MessageOutcome, type TellExtras } from "../channel.ts";
import { telegramApi, TelegramError, telegramProblem, type InlineButton, type TelegramApi, type TelegramUpdate, type TelegramUser } from "./api.ts";
import { plainHtml, splitReply, valuesHtml } from "./format.ts";
import { telegramState, type Owner, type Outgoing, type TelegramState } from "./state.ts";

export type TelegramChannelOptions = {
  readonly api: TelegramApi;
  readonly state: TelegramState;
  /**
   * The person's message; resolves when the turn it started or joined has ended, and what was made of it. Stop the
   * channel after these have settled and each one's mark is written by then.
   */
  readonly onMessage: (message: IncomingMessage) => Promise<MessageOutcome>;
  /** A problem the person must see outside Telegram (the app's window, the command's output), in plain words. */
  readonly onProblem: (text: string) => void;
  /** "Ask me again" tapped on a card that got no answer: a fresh card for the same call (running/conversation.ts). */
  readonly onAskAgain?: (callId: string) => Promise<AskedAgain>;
  readonly now?: () => Date;
  readonly pollSeconds?: number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

/** A batch item's text, the most shown whole on Telegram's card (a message holds 4,096 characters in all). */
const longestBatchItem = 600;

const choiceLetters = { yes_once: "y", no: "n", yes_always: "a", show_all: "s" } as const;
const sendGapMs = 1_100;
const typingEveryMs = 4_000;
const longestCardContent = 3_000;
/** The most parts "Show all" sends; past them the window shows the rest, and Telegram offers only the no. */
const mostParts = 12;
const tooLongForTelegram = "The rest is too long for Telegram: read it in hubnx Agent's window on your computer, and answer it there.";
const wrongCodesAllowed = 5;
const awayNoticeMs = 24 * 60 * 60_000;
const lateMs = 10 * 60_000;
/** As cards say where they were answered: "answered on Telegram". */
const channelName = "Telegram";

export function telegramChannel(options: TelegramChannelOptions) {
  const { api, state } = options;
  const now = options.now ?? (() => new Date());
  const pollSeconds = options.pollSeconds ?? 50;
  const stopping = new AbortController();
  const sleep = options.sleep ?? ((ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  }));
  let bot: TelegramUser | null = null;
  let owner: Owner | null = null;
  let polling: Promise<void> | null = null;
  // Cards waiting for the person's tap, by their random id; gone after a restart, so an old card has expired.
  // `shownElsewhere`: the window shows it too, so a tap here says "answered on Telegram" on both copies.
  // `offered`: the letters its buttons carry now; a card cut short offers only "Show all" and no until it's shown whole.
  // `askId`: the ask's own id, for an answer elsewhere; `whole`: the card as it reads once all of it has been sent.
  const waiting = new Map<string, { readonly offered: ReadonlySet<string>; readonly chatId: number; readonly messageId: number; readonly card: AskedCard; readonly askId: string; readonly shownElsewhere: boolean; readonly whole: string; readonly answers: readonly (readonly InlineButton[])[]; resolve(answer: PersonAnswer): void }>();
  // "Ask me again" buttons by a short token (Telegram's button data is 64 bytes at most), the newest kept.
  const askAgainTokens = new Map<string, string>();
  const askAgainCards = new Map<string, string>();
  // Cards whose outcome is still to come, by their tool call, for `settleCard` to edit once more: one answered yes
  // (`running`: it ran or failed) or one withdrawn (a stop, or its deadline: "no answer by …"). `answeredOn`: the
  // channel it was answered on, when it was shown on more than one.
  const settling = new Map<string, { readonly chatId: number; readonly messageId: number; readonly card: AskedCard; readonly running: boolean; readonly answeredOn: string | null }>();
  // An answer given elsewhere while a card was being sent (and what came of it, if that came too), by its ask's id:
  // it ends with them once it's sent, instead of as withdrawn.
  // Each message's edits in order, the newest text winning over one not sent yet (telegram 5 and 6).
  const edits = new Map<number, { latest: number; chain: Promise<void> }>();
  const answeredWhileSending = new Map<string, { readonly callId: string; readonly answer: PersonAnswer; readonly on: string; readonly outcome: CardOutcome | null }>();
  // The tool call of each card being sent, by its ask's id, so an answer from elsewhere can be kept for it.
  const sendingCall = new Map<string, string>();
  // What came of a card withdrawn (a stop, its deadline) while it was still being sent, by its tool call: it ends with
  // that once sent, never as plainly withdrawn (step 4's run: a stop during a slow send lost "no answer by …").
  const settledWhileSending = new Map<string, CardOutcome>();
  // Set when hubnx Agent begins closing: a card withdrawn from then on was cut off by the close.
  let closingNow = false;
  const ended = (card: AskedCard, outcome: CardOutcome, answeredOn: string | null) => `${card.summary}\n\n${cardOutcomeWords(card, outcome, answeredOn)}`;
  const answered = (answer: PersonAnswer): CardOutcome => (answer === "no" ? { kind: "said_no" } : { kind: "running", always: answer === "yes_always" });
  let pausedUntil = 0;
  let lastSendAt = 0;
  let flushing: Promise<void> = Promise.resolve();
  let conflictTold = false;

  const isOwner = (from: TelegramUser | undefined, chatId: number | undefined) => owner !== null && from !== undefined && from.id === owner.userId && chatId === owner.chatId;

  /**
   * Sends one message now, paced to one a second and paused for Telegram's wait; HTML refused → plain text, which
   * gets the same waits and the same second try (a plain copy that met a wait was given up: the Telegram review).
   */
  async function sendNow(chatId: number, html: string, plain: string, sending: { readonly buttons?: readonly (readonly InlineButton[])[]; readonly silent?: boolean } = {}): Promise<number> {
    let asHtml = true;
    for (let attempt = 0; ; attempt++) {
      const wait = Math.max(pausedUntil - Date.now(), lastSendAt + sendGapMs - Date.now(), 0);
      if (wait > 0) await sleep(wait, stopping.signal);
      lastSendAt = Date.now();
      try {
        return (await api.sendMessage(chatId, asHtml ? html : plain, { html: asHtml, ...sending })).message_id;
      } catch (error) {
        if (!(error instanceof TelegramError)) throw error;
        if (error.kind === "rejected" && asHtml) {
          asHtml = false;
          continue;
        }
        if (error.kind === "rejected") throw error;
        if (error.kind === "rate_limited") {
          // Every send waits, not just this one: the limit is the bot's.
          pausedUntil = Date.now() + (error.retryAfterSeconds ?? 1) * 1000;
          continue;
        }
        if ((error.kind === "network" || error.kind === "server") && attempt < 1) continue;
        throw error;
      }
    }
  }

  /**
   * Edits a card: one message's edits in the order they're asked, only the newest sent when several wait; paced like
   * sends and waiting out Telegram's "too many requests", HTML refused read as plain; a last refusal said, never
   * dropped silently (step 3's review, telegram 5 and 6).
   */
  function editCard(chatId: number, messageId: number, text: string, editing: { readonly html?: boolean; readonly buttons?: readonly (readonly InlineButton[])[] } = {}): void {
    const entry = edits.get(messageId) ?? { latest: 0, chain: Promise.resolve() };
    const mine = ++entry.latest;
    entry.chain = entry.chain.then(async () => {
      if (mine !== entry.latest) return;
      let asHtml = editing.html === true;
      for (let attempt = 0; attempt < 4; attempt++) {
        const wait = Math.max(pausedUntil - Date.now(), lastSendAt + sendGapMs - Date.now(), 0);
        if (wait > 0) await sleep(wait, stopping.signal);
        // A newer edit came while this one waited: it's the one to send.
        if (mine !== entry.latest) return;
        lastSendAt = Date.now();
        try {
          await api.editMessage(chatId, messageId, asHtml ? text : htmlToPlain(text), { html: asHtml, ...(editing.buttons ? { buttons: editing.buttons } : {}) });
          return;
        } catch (error) {
          if (error instanceof TelegramError && error.kind === "rate_limited") {
            pausedUntil = Date.now() + (error.retryAfterSeconds ?? 1) * 1000;
            continue;
          }
          if (error instanceof TelegramError && error.kind === "rejected" && asHtml) {
            asHtml = false;
            continue;
          }
          // Unchanged text is Telegram's "not modified": nothing to do.
          if (error instanceof Error && /not modified/i.test(error.message)) return;
          if (attempt === 3 || !(error instanceof TelegramError) || !(error.kind === "network" || error.kind === "server")) break;
        }
      }
      options.onProblem("A card on Telegram couldn't be updated; the window shows how it ended.");
    });
    edits.set(messageId, entry);
    void entry.chain.then(() => {
      if (edits.get(messageId)?.latest === mine) edits.delete(messageId);
    });
  }

  /** Sends what's waiting in the outbox, oldest first, one at a time. */
  function flush(): Promise<void> {
    flushing = flushing.then(async () => {
      for (const message of await state.unsent()) {
        try {
          await state.markSent(message.id, await sendNow(message.chatId, message.html, message.plain, { ...(message.buttons ? { buttons: message.buttons } : {}), ...(message.silent ? { silent: true } : {}) }));
        } catch (error) {
          if (error instanceof TelegramError && error.kind === "unauthorized") return; // Polling says so.
          // Tried twice: Telegram has no way to send again without risking a copy, so it's given up, said once.
          await state.giveUp(message.id, error instanceof TelegramError ? error.kind : "failed");
          options.onProblem("A reply couldn't be sent to Telegram after two tries; it's kept in hubnx Agent's log.");
        }
      }
    });
    return flushing;
  }

  /** `tail`: plain text under the last part (a receipt), never read as Markdown, so a name like `_draft_.md` stays whole. */
  async function queue(chatId: number, markdown: string, delivery?: Delivery, tail?: string): Promise<void> {
    const parts = [...splitReply(markdown)];
    if (tail) {
      const last = parts.at(-1);
      const html = plainHtml(tail);
      if (last && last.html.length + html.length + 2 <= 4_000) parts[parts.length - 1] = { html: `${last.html}\n\n${html}`, plain: `${last.plain}\n\n${tail}` };
      else parts.push({ html, plain: tail });
    }
    for (const part of parts) await state.queue({ id: randomBytes(9).toString("base64url"), chatId, html: part.html, plain: part.plain, ...(delivery?.silent ? { silent: true } : {}) } satisfies Outgoing);
    await flush();
  }

  /** Tells the paired person something, on their private chat; a receipt goes under it as one plain line. */
  async function tell(markdown: string, extras?: TellExtras): Promise<void> {
    if (!owner) throw new Error("Telegram isn't paired with anyone yet");
    await queue(owner.chatId, markdown, extras?.delivery, extras?.receipt ? receiptOneLine(extras.receipt) : undefined);
  }

  /**
   * Handles one update, in order with the others. A message's turn is started, not waited for: it comes back
   * inside an object (a promise inside a promise would be waited for too), so the next update (a message sent
   * during the turn) still reaches it.
   */
  async function handle(update: TelegramUpdate): Promise<{ readonly turn: Promise<MessageOutcome> } | void> {
    // The one check, first, for every kind of update: nothing is downloaded, read or answered before it.
    if (update.callback_query) {
      const tap = update.callback_query;
      if (!isOwner(tap.from, tap.message?.chat.id)) {
        await api.answerCallback(tap.id).catch(() => undefined);
        return;
      }
      await handleTap(tap.id, tap.data ?? "", tap.message?.chat.id ?? 0, tap.message?.message_id ?? 0);
      return;
    }
    if (update.my_chat_member) {
      const { chat, new_chat_member } = update.my_chat_member;
      if (chat.type !== "private" && (new_chat_member.status === "member" || new_chat_member.status === "administrator")) {
        // No groups in v0: the bot leaves, and the person hears why.
        await api.leaveChat(chat.id).catch(() => undefined);
        if (owner) await tell("Someone added your bot to a group, so hubnx Agent left it: groups aren't supported yet.");
      }
      return;
    }
    const message = update.message ?? update.edited_message;
    if (!message || message.chat.type !== "private" || !message.from) return;
    if (!owner) {
      await tryPairing(message.from, message.chat.id, message.text ?? "");
      return;
    }
    if (!isOwner(message.from, message.chat.id)) return; // A stranger: ignored, without a word.
    // Anything but text (a voice note, a picture, a sticker, a video with a caption) gets a word back, never silence,
    // and a caption alone is never passed on as if it were the whole message (the Telegram review).
    if (message.text === undefined) {
      await tell(message.voice ? "Voice notes aren't supported yet; please type it." : "Only text messages are supported yet; for a file, put it in hubnx Agent's folder on the computer, or paste its text.");
      return;
    }
    const text = message.text;
    if (text.trim() === "") return;
    if (text.startsWith("/start")) return; // The pairing link, sent again: nothing to do.
    // "Typing" while hubnx Agent works, not while it waits for the person's tap.
    const typing = setInterval(() => void (waiting.size === 0 ? api.sendTyping(message.chat.id).catch(() => undefined) : undefined), typingEveryMs);
    void api.sendTyping(message.chat.id).catch(() => undefined);
    // A forwarded message is someone else's words (or an inline bot's): outside content, never the person's instruction.
    const origin = message.forward_origin;
    const from = origin ? (origin.sender_user ? [origin.sender_user.first_name, origin.sender_user.username ? `@${origin.sender_user.username}` : ""].filter(Boolean).join(" ") : origin.sender_user_name ?? origin.chat?.title ?? origin.sender_chat?.title ?? "someone") : null;
    const outsideContent = from !== null ? `a message forwarded from ${from}` : message.via_bot ? `a message from the bot @${message.via_bot.username ?? "unknown"}` : null;
    const shown = outsideContent ? `[The person forwarded ${outsideContent.replace(/^a message /, "a message ")}:] ${text}` : update.edited_message ? `[The person edited an earlier message to:] ${text}` : text;
    return { turn: options.onMessage({ content: [{ type: "text", text: shown }], sentAt: new Date((message.edit_date ?? message.date) * 1000), edited: update.edited_message !== undefined, outsideContent }).finally(() => clearInterval(typing)) };
  }

  async function tryPairing(from: TelegramUser, chatId: number, text: string): Promise<void> {
    const pairing = await state.pairing();
    if (!pairing || Date.parse(pairing.expiresAt) < now().getTime()) return;
    const sent = /^\/start\s+([A-Za-z0-9_-]{1,64})$/.exec(text.trim())?.[1];
    if (sent !== pairing.code) {
      // Wrong codes are counted: past a few, the code is spent, and a new one has to be made on the computer.
      if (sent !== undefined) await state.setPairing(pairing.wrongTries + 1 >= wrongCodesAllowed ? null : { ...pairing, wrongTries: pairing.wrongTries + 1 });
      return;
    }
    owner = { userId: from.id, chatId, pairedAt: now().toISOString(), botName: bot?.username ?? "" };
    await state.setOwner(owner);
    await state.setPairing(null);
    await tell("Paired: this chat is now your hubnx Agent. Only you can talk to it here.");
  }

  /** The person answered this card in the window: it ends here with their answer, its buttons gone. */
  function answeredElsewhere(askId: string, answer: PersonAnswer, on: string): void {
    const callBeingSent = sendingCall.get(askId);
    if (callBeingSent !== undefined) answeredWhileSending.set(askId, { callId: callBeingSent, answer, on, outcome: null });
    for (const [cardId, card] of waiting) {
      if (card.askId !== askId) continue;
      waiting.delete(cardId);
      const outcome = answered(answer);
      if (outcome.kind === "running") settling.set(card.card.callId, { chatId: card.chatId, messageId: card.messageId, card: card.card, running: true, answeredOn: on });
      card.resolve(answer);
      editCard(card.chatId, card.messageId, ended(card.card, outcome, on));
    }
  }

  /** An "Ask me again" button for this call, by a fresh short token; only the newest few are kept. `words`: the card without it, once asked. */
  function askAgainButton(callId: string, words: string): InlineButton {
    const token = randomBytes(9).toString("base64url");
    askAgainTokens.set(token, callId);
    askAgainCards.set(token, words);
    for (const old of [...askAgainTokens.keys()].slice(0, Math.max(0, askAgainTokens.size - 50))) {
      askAgainTokens.delete(old);
      askAgainCards.delete(old);
    }
    return { text: "Ask me again", callback_data: `g1:${token}` };
  }

  async function handleTap(callbackId: string, data: string, chatId: number, messageId: number): Promise<void> {
    if (data.startsWith("g1:")) {
      const token = data.slice(3);
      const callId = askAgainTokens.get(token);
      if (!callId || !options.onAskAgain) {
        await api.answerCallback(callbackId, "This card has expired.").catch(() => undefined);
        return;
      }
      await api.answerCallback(callbackId, "Asking again").catch(() => undefined);
      // The token is spent, and the old card loses its button, only once a fresh card is asked: a busy hubnx Agent
      // leaves the button working (step 3's review, telegram 8).
      void options
        .onAskAgain(callId)
        .then((asked) => {
          if (asked !== "asked") return;
          askAgainTokens.delete(token);
          const card = askAgainCards.get(token);
          askAgainCards.delete(token);
          if (card) editCard(chatId, messageId, card);
        })
        .catch((error: unknown) => options.onProblem(`Couldn't ask again: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    const [version, cardId, letter] = data.split(":");
    const card = version === "a1" && cardId ? waiting.get(cardId) : undefined;
    if (!card || card.chatId !== chatId || card.messageId !== messageId) {
      // Only the tap is answered: the message keeps how it ended ("· answered in the app"), never overwritten (telegram 10).
      await api.answerCallback(callbackId, "This card has expired.").catch(() => undefined);
      return;
    }
    if (!letter || !card.offered.has(letter)) {
      await api.answerCallback(callbackId, "That isn't one of this card's choices.").catch(() => undefined);
      return;
    }
    if (letter === choiceLetters.show_all) {
      await api.answerCallback(callbackId, "Sending all of it").catch(() => undefined);
      // Sent apart from the updates, so a /stop or another tap isn't held behind it (telegram 7).
      void showAll(cardId!, card).catch((error: unknown) => options.onProblem(`A card's whole text couldn't be sent to Telegram: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    // The first answer wins: the card is taken from the waiting list before anything else, and its edit is asked
    // before the answer goes on, so what came of it can never be overwritten by "working on it" (telegram 5).
    waiting.delete(cardId!);
    const answer: PersonAnswer = letter === "y" ? "yes_once" : letter === "a" ? "yes_always" : "no";
    const outcome = answered(answer);
    const answeredOn = card.shownElsewhere ? channelName : null;
    if (outcome.kind === "running") settling.set(card.card.callId, { chatId, messageId, card: card.card, running: true, answeredOn });
    editCard(chatId, messageId, ended(card.card, outcome, answeredOn));
    card.resolve(answer);
    await api.answerCallback(callbackId, answer === "no" ? card.card.no : card.card.yes).catch(() => undefined);
  }

  /**
   * The whole of a card cut short, in messages of its own split where the text breaks, then its yes: nothing is
   * approved unread. A card that ended meanwhile (answered elsewhere, past its deadline, hubnx Agent closing) gets nothing
   * more and no buttons back (telegram 1); past `mostParts` the rest is the window's to show, and Telegram keeps only
   * the no (telegram 7).
   */
  async function showAll(cardId: string, card: NonNullable<ReturnType<typeof waiting.get>>): Promise<void> {
    const parts = textParts(card.card.content ?? "", longestCardContent);
    const stillWaiting = () => waiting.get(cardId)?.messageId === card.messageId && !closingNow && !stopping.signal.aborted;
    for (const part of parts.slice(0, mostParts)) {
      if (!stillWaiting()) return;
      await sendNow(card.chatId, `<pre>${plainHtml(part)}</pre>`, part);
    }
    if (!stillWaiting()) return;
    if (parts.length > mostParts) {
      await sendNow(card.chatId, plainHtml(tooLongForTelegram), tooLongForTelegram);
      return;
    }
    const current = waiting.get(cardId)!;
    waiting.set(cardId, { ...current, offered: new Set(current.answers.flat().map((button) => button.callback_data.split(":")[2] ?? "")) });
    editCard(card.chatId, card.messageId, current.whole, { html: true, buttons: current.answers });
  }

  /** Asks the person on their private chat, with buttons; resolves with their tap, or "no" when the ask is withdrawn. */
  const askPerson = async (card: AskedCard, signal: AbortSignal, asking?: Asking): Promise<PersonAnswer> => {
    if (closingNow || stopping.signal.aborted) throw new Error("hubnx Agent is closing, so nobody can be asked");
    if (!owner) throw new Error("Telegram isn't paired with anyone yet, so nobody can be asked");
    const cardId = randomBytes(16).toString("base64url");
    const fixed = cardLines(card);
    const lines = [`<b>${plainHtml(card.summary)}</b>`, ...(card.lead ? [valuesHtml(card.lead)] : [])];
    // A batch: each item as its own card would say it; picking some needs the window (v1-step5.md › 5b).
    // Each item whole, or (one too long for a message) the batch answered on the computer: never a yes over text the
    // person wasn't shown (step 5's review, S3).
    const batchTooLong = (card.batch ?? []).some((item) => item.content !== null && Array.from(item.content).length > longestBatchItem);
    for (const [index, item] of (card.batch ?? []).entries()) lines.push(`${index + 1}. <b>${plainHtml(item.summary)}</b>${item.lead ? `\n${plainHtml(item.lead)}` : ""}${item.content && !batchTooLong ? `\n<pre>${plainHtml(item.content)}</pre>` : ""}${item.facts.length > 0 ? `\n${plainHtml(item.facts.join(" · "))}` : ""}`);
    if (card.batch) lines.push(batchTooLong ? "Some of these are too long to show here: read and answer them in hubnx Agent on your computer." : "To send only some of them, use hubnx Agent on your computer.");
    // Too long to show whole on the card: its start, and "Show all" before a yes is offered (the roadmap's debt row).
    const cut = card.content !== null && Array.from(card.content).length > longestCardContent;
    if (card.content) lines.push(`<pre>${plainHtml(cut ? `${Array.from(card.content).slice(0, longestCardContent).join("")}…` : card.content)}</pre>`);
    // Where the card says how it's read: its start for now, and once sent whole, where the rest is (telegram 12).
    const cutAt = lines.length;
    if (cut) lines.push("This is its start: Show all sends the rest, then you can say yes.");
    // No To line where the title already names the one recipient, or a fact lists them (decision 5).
    if (card.recipient && !card.summary.includes(card.recipient) && !fixed.facts.some((fact) => fact.startsWith("To: "))) lines.push(`To: <b>${plainHtml(card.recipient)}</b>`);
    if (fixed.facts.length > 0) lines.push(valuesHtml(fixed.facts.join(" · ")));
    if (fixed.warning) lines.push(`⚠ ${plainHtml(fixed.warning)}`);
    if (fixed.source) lines.push(plainHtml(fixed.source));
    lines.push(plainHtml(fixed.deadline));
    // Settings live on the computer: the card says where, since Telegram can't open them.
    if (card.changeSetting === "monthly_cap") lines.push("The cap can be changed in hubnx Agent's Settings on your computer.");
    // Editing the text or saving a draft needs the window (v1-step5.md › 5b): said, so the person knows they can.
    if (card.editable || card.offerDraft) lines.push("To edit it or save it as a draft, use hubnx Agent on your computer.");
    const answers: InlineButton[][] = [[{ text: card.yes, callback_data: `a1:${cardId}:${choiceLetters.yes_once}` }, { text: card.no, callback_data: `a1:${cardId}:${choiceLetters.no}` }]];
    if (card.offerAlways) answers.push([{ text: card.offerAlways, callback_data: `a1:${cardId}:${choiceLetters.yes_always}` }]);
    const buttons: InlineButton[][] = batchTooLong ? [[{ text: card.no, callback_data: `a1:${cardId}:${choiceLetters.no}` }]] : cut ? [[{ text: "Show all", callback_data: `a1:${cardId}:${choiceLetters.show_all}` }, { text: card.no, callback_data: `a1:${cardId}:${choiceLetters.no}` }]] : answers;
    const offered = new Set(buttons.flat().map((button) => button.callback_data.split(":")[2] ?? ""));
    const html = lines.join("\n\n");
    const whole = cut ? [...lines.slice(0, cutAt), "Its whole text is in the messages below.", ...lines.slice(cutAt + 1)].join("\n\n") : html;
    const askId = asking?.askId ?? cardId;
    let messageId: number;
    sendingCall.set(askId, card.callId);
    try {
      messageId = await sendNow(owner.chatId, html, htmlToPlain(html), { buttons, ...(asking?.silent ? { silent: true } : {}) });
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
      if (outcome.kind === "running") settling.set(card.callId, { chatId: owner.chatId, messageId, card, running: true, answeredOn: before.on });
      editCard(owner.chatId, messageId, ended(card, outcome, before.on));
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
        editCard(owner!.chatId, messageId, ended(card, closingNow ? { kind: "closed" } : { kind: "withdrawn" }, null));
        settling.set(card.callId, { chatId: owner!.chatId, messageId, card, running: false, answeredOn: null });
        const settled = settledWhileSending.get(card.callId);
        settledWhileSending.delete(card.callId);
        if (settled) settle(card.callId, settled);
        done("no");
      };
      waiting.set(cardId, { offered, chatId: owner!.chatId, messageId, card, askId, shownElsewhere: (asking?.alsoAskedOn.length ?? 0) > 0, whole, answers, resolve: done });
      signal.addEventListener("abort", withdraw, { once: true });
      if (signal.aborted) withdraw();
      settledWhileSending.delete(card.callId);
    });
  };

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
    editCard(card.chatId, card.messageId, words, again ? { buttons: [[again]] } : {});
  }

  async function poll(): Promise<void> {
    let backoff = 1_000;
    while (!stopping.signal.aborted) {
      let updates: TelegramUpdate[];
      try {
        // A poll that hangs (after the computer slept, say) is given up and started again.
        updates = await api.getUpdates(await state.nextOffset(), pollSeconds, AbortSignal.any([stopping.signal, AbortSignal.timeout((pollSeconds + 40) * 1000)]));
      } catch (error) {
        if (stopping.signal.aborted) return;
        if (error instanceof TelegramError && error.kind === "unauthorized") {
          options.onProblem("Telegram refused the bot's token (it may have been revoked in BotFather). Set the bot up again in hubnx Agent's settings.");
          return;
        }
        if (error instanceof TelegramError && error.kind === "conflict") {
          if (!conflictTold) options.onProblem("Another program is also using this bot (another hubnx Agent, or OpenClaw if the bot came from it): only one can at a time. Close the other one.");
          conflictTold = true;
          await sleep(30_000, stopping.signal);
          continue;
        }
        if (error instanceof TelegramError && error.kind === "rate_limited") {
          await sleep((error.retryAfterSeconds ?? 1) * 1000, stopping.signal);
          continue;
        }
        await sleep(backoff, stopping.signal);
        backoff = Math.min(backoff * 2, 60_000);
        continue;
      }
      backoff = 1_000;
      conflictTold = false;
      await state.setLastPollAt(now());
      // Saved before anything acts on them; polling then moves past them.
      for (const update of await state.receive(updates)) dispatch(update);
    }
  }

  // Updates are taken one at a time, in order (five wrong codes at once must count as five); a turn they start runs
  // on, and its update is marked handled when it ends, so a crash during it hands the message on to the restart.
  // A turn still running when hubnx Agent closes (or crashes) never marks its update, so the restart handles it again.
  let handling: Promise<void> = Promise.resolve();
  // Marks being written for turns that have ended: closing waits for these, never for a turn still running.
  const marking = new Set<Promise<void>>();
  function dispatch(update: TelegramUpdate): void {
    const failed = (error: unknown) => options.onProblem(`A Telegram message couldn't be handled (${error instanceof Error ? error.message : "it failed"}).`);
    // A failed mark is said, never left to stop the process.
    const mark = () => {
      const marked = state.markHandled(update.update_id).catch(failed);
      marking.add(marked);
      void marked.then(() => marking.delete(marked));
      return marked;
    };
    handling = handling.then(async () => {
      try {
        const started = await handle(update);
        // Marked when its turn ends, as its outcome says; a failed turn is said, and marked.
        if (started) {
          void started.turn.then(
            (outcome) => (outcome === "answered" ? mark() : undefined),
            (error: unknown) => {
              failed(error);
              return mark();
            },
          );
        } else await state.markHandled(update.update_id);
      } catch (error) {
        failed(error);
        await state.markHandled(update.update_id);
      }
    });
  }

  return {
    name: channelName,
    /**
     * The bot takes the assistant's name, when it isn't that already: the person sees whom they're talking to. Its own
     * BotFather name is kept the first time, and given back when the name goes back to hubnx Agent's (telegram 14).
     */
    async named(name: string): Promise<void> {
      const shown = await api.getMyName();
      const original = await state.originalName();
      if (name === defaultAssistantName) {
        if (original !== null && shown !== original) await api.setMyName(original);
        return;
      }
      if (original === null) await state.setOriginalName(shown);
      if (shown !== name) await api.setMyName(name);
    },
    askPerson,
    canAsk: () => owner !== null && !closingNow && !stopping.signal.aborted,
    answeredElsewhere,
    tell,
    closing(): void {
      closingNow = true;
    },
    settleCard: settle,
    /** Starts the channel: checks the token (a refusal said in plain words), picks up what a crash left, and polls. */
    async start(): Promise<void> {
      bot = await api.getMe().catch((error: unknown) => {
        throw new Error(telegramProblem(error));
      });
      owner = await state.owner();
      const lastPoll = await state.lastPollAt();
      if (owner && lastPoll && now().getTime() - Date.parse(lastPoll) > awayNoticeMs) {
        await tell(`hubnx Agent was away from ${new Date(lastPoll).toISOString().slice(0, 16).replace("T", " ")} UTC: messages sent more than a day before now may not have reached it.`);
      }
      await flush();
      for (const update of await state.unhandled()) dispatch(update);
      polling = poll();
    },
    /** A pairing link to show on the computer (and as a QR code): one use, ten minutes. */
    async pairingLink(): Promise<{ readonly link: string; readonly expiresAt: string }> {
      if (!bot?.username) bot = await api.getMe();
      const pairing = await state.newPairing(now());
      return { link: `https://t.me/${bot.username}?start=${pairing.code}`, expiresAt: pairing.expiresAt };
    },
    paired: () => owner,
    /** How late a message is, for answering with its age said; null when it isn't. */
    lateBy: (sentAt: Date) => (now().getTime() - sentAt.getTime() > lateMs ? now().getTime() - sentAt.getTime() : null),
    async stop(): Promise<void> {
      stopping.abort();
      // A card still waiting is withdrawn (its turn has been stopped first, so this isn't recorded as the person's no).
      for (const [id, card] of waiting) {
        waiting.delete(id);
        editCard(card.chatId, card.messageId, ended(card.card, { kind: "closed" }, null));
        card.resolve("no");
      }
      // Running when hubnx Agent closed: its result never came.
      for (const [callId, card] of settling) {
        settling.delete(callId);
        if (card.running) editCard(card.chatId, card.messageId, ended(card.card, { kind: "may_have_run" }, card.answeredOn));
      }
      await polling;
      await handling;
      // A turn that ended before this was called starts its mark a few promise steps later: one turn of the event
      // loop lets every such step run, so its mark is among those waited for.
      await setImmediate();
      await Promise.all(marking);
      await flushing;
    },
  };
}

export type TelegramChannel = ReturnType<typeof telegramChannel>;

/** The person's own bot as a channel of the running hubnx Agent (running/start.ts); `base` is for a stand-in's address. */
export function telegramChannelMaker(options: { readonly dataFolder: string; readonly token: string; readonly onProblem: (text: string) => void; readonly base?: string }): ChannelMaker {
  return (answer, askAgain) => telegramChannel({ api: telegramApi(options.token, options.base ? { base: options.base } : {}), state: telegramState(options.dataFolder), onMessage: answer, onAskAgain: askAgain, onProblem: options.onProblem });
}
// Checked here, so a change that breaks the contract fails where it's made.
telegramChannel satisfies (options: TelegramChannelOptions) => Channel;

/** A card's text without its tags, and with what HTML escaped shown as itself (`a < b`, never `a &lt; b`). */
function htmlToPlain(html: string): string {
  return html.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

/**
 * Text in parts of at most `size` characters, for messages Telegram takes whole, split where the text breaks: at a line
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
