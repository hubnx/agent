// The Telegram channel (docs/port/telegram.md): polls the person's own bot from their computer, saves every update
// before anything else, lets through only the paired person's private messages and taps (one check, first), and
// sends replies through an outbox so nothing is lost or sent twice without cause.

import { randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { AskedCard, PersonAnswer } from "../../agent/guard.ts";
import { defaultAssistantName } from "../../running/assistant.ts";
import { askedCards } from "../asked-cards.ts";
import { attachmentLimits, type ClaimedFile } from "../attachments.ts";
import { cardLayout, choiceData, choicesOf, type CardLine, type ChoiceButton } from "../card-layout.ts";
import { lateBy, receiptOneLine, type AskedAgain, type Asking, type Channel, type ChannelMaker, type Delivery, type IncomingMessage, type MessageOutcome, type TellExtras } from "../channel.ts";
import { firstPartOf, forwardedFilesNotRead, forwardedPart, noFiles, readAndKeepFiles, type FilesRead } from "../message-files.ts";
import { editsInOrder, sendPacing } from "../pacing.ts";
import { tryPairingCode } from "../pairing.ts";
import type { WhereToSave } from "../saved-attachments.ts";
import { telegramApi, TelegramError, telegramProblem, type InlineButton, type TelegramApi, type TelegramUpdate, type TelegramUser } from "./api.ts";
import { filesNamedBy, notReadLine, type NamedFile } from "./files.ts";
import { plainHtml, replyWithTail, valuesHtml } from "./format.ts";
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
  /** Where a file the person sends is kept (the files folder's "From chats"), so the agent can use it again. */
  readonly attachments: WhereToSave;
  readonly now?: () => Date;
  readonly pollSeconds?: number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

/** Where a card is shown: its chat and message. */
type CardHandle = { readonly chatId: number; readonly messageId: number };

/** A batch item's text, the most shown whole on Telegram's card (a message holds 4,096 characters in all). */
const longestBatchItem = 600;

const sendGapMs = 1_100;
const typingEveryMs = 4_000;
const longestCardContent = 3_000;
// Said for files that aren't read, so a forwarded or inline bot's picture, or a picture swapped in an edit, is never met with silence.
const viaBotFilesNotRead = "hubnx Agent doesn't read files inside a message sent through another bot: send the file itself.";
const editedFilesNotRead = "hubnx Agent reads a file when it is sent, not when a message is edited: send it again as a new message.";
const tooLongForTelegram = "The rest is too long for Telegram: read it in hubnx Agent's window on your computer, and answer it there.";
const awayNoticeMs = 24 * 60 * 60_000;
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
  const pacing = sendPacing(sendGapMs);
  let flushing: Promise<void> = Promise.resolve();
  let conflictTold = false;

  /** Every card this channel has asked and not yet seen ended: the shared rules (../asked-cards.ts), drawn and pressed here. */
  const cards = askedCards<CardHandle, readonly (readonly InlineButton[])[]>(
    {
      channelName,
      edit: (handle, edit) => editCard(handle.chatId, handle.messageId, edit.text, { html: edit.formatted, ...(edit.buttons ? { buttons: edit.buttons } : {}) }),
      same: (a, b) => a.chatId === b.chatId && a.messageId === b.messageId,
      askAgainButtons: (data) => [[{ text: "Ask me again", callback_data: data }]],
      wholeText: {
        partSize: longestCardContent,
        send: async (handle, part) => void (await sendNow(handle.chatId, `<pre>${plainHtml(part)}</pre>`, part)),
        sayTooLong: async (handle) => void (await sendNow(handle.chatId, plainHtml(tooLongForTelegram), tooLongForTelegram)),
      },
    },
    { onProblem: options.onProblem, ...(options.onAskAgain ? { onAskAgain: options.onAskAgain } : {}) },
  );

  const isOwner = (from: TelegramUser | undefined, chatId: number | undefined) => owner !== null && from !== undefined && from.id === owner.userId && chatId === owner.chatId;

  /**
   * Sends one message now, paced to one a second and paused for Telegram's wait; HTML refused → plain text, which
   * gets the same waits and the same second try (a plain copy that met a wait was given up: the Telegram review).
   */
  async function sendNow(chatId: number, html: string, plain: string, sending: { readonly buttons?: readonly (readonly InlineButton[])[]; readonly silent?: boolean } = {}): Promise<number> {
    let asHtml = true;
    for (let attempt = 0; ; attempt++) {
      const wait = pacing.waitMs();
      if (wait > 0) await sleep(wait, stopping.signal);
      pacing.sent();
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
          pacing.pauseFor(error.retryAfterSeconds ?? 1);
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
  const editCard = (() => {
    const inOrder = editsInOrder<number, { readonly chatId: number; readonly text: string; readonly html: boolean; readonly buttons?: readonly (readonly InlineButton[])[] }>(async (messageId, edit, isNewest) => {
      let asHtml = edit.html;
      for (let attempt = 0; attempt < 4; attempt++) {
        const wait = pacing.waitMs();
        if (wait > 0) await sleep(wait, stopping.signal);
        // A newer edit came while this one waited: it's the one to send.
        if (!isNewest()) return;
        pacing.sent();
        try {
          await api.editMessage(edit.chatId, messageId, asHtml ? edit.text : htmlToPlain(edit.text), { html: asHtml, ...(edit.buttons ? { buttons: edit.buttons } : {}) });
          return;
        } catch (error) {
          if (error instanceof TelegramError && error.kind === "rate_limited") {
            pacing.pauseFor(error.retryAfterSeconds ?? 1);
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
    return (chatId: number, messageId: number, text: string, editing: { readonly html?: boolean; readonly buttons?: readonly (readonly InlineButton[])[] } = {}): void =>
      void inOrder(messageId, { chatId, text, html: editing.html === true, ...(editing.buttons ? { buttons: editing.buttons } : {}) });
  })();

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
    for (const part of replyWithTail(markdown, tail)) await state.queue({ id: randomBytes(9).toString("base64url"), chatId, html: part.html, plain: part.plain, ...(delivery?.silent ? { silent: true } : {}) } satisfies Outgoing);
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
    const files = filesNamedBy(message);
    // Anything that is neither words nor a photo or a file (a voice note, a sticker, a video with a caption) gets a word
    // back, never silence, and a caption alone is never passed on as if it were the whole message (the Telegram review).
    if (message.text === undefined && files.length === 0) {
      await notice(message.chat.id, notReadLine(message));
      return;
    }
    // A photo's or a file's words are its caption, which may be empty.
    const text = message.text ?? message.caption ?? "";
    if (message.text !== undefined && text.trim() === "") return;
    if (message.text?.startsWith("/start")) return; // The pairing link, sent again: nothing to do.
    // "Typing" while hubnx Agent works, not while it waits for the person's tap.
    const typing = setInterval(() => void (cards.waitingCount() === 0 ? api.sendTyping(message.chat.id).catch(() => undefined) : undefined), typingEveryMs);
    const stopTyping = () => clearInterval(typing);
    void api.sendTyping(message.chat.id).catch(() => undefined);
    try {
      // A forwarded message is someone else's words (or an inline bot's): outside content, never the person's instruction.
      const origin = message.forward_origin;
      const from = origin ? (origin.sender_user ? [origin.sender_user.first_name, origin.sender_user.username ? `@${origin.sender_user.username}` : ""].filter(Boolean).join(" ") : origin.sender_user_name ?? origin.chat?.title ?? origin.sender_chat?.title ?? "someone") : null;
      const outsideContent = from !== null ? `a message forwarded from ${from}` : message.via_bot ? `a message from the bot @${message.via_bot.username ?? "unknown"}` : null;
      const edited = update.edited_message !== undefined;
      // What isn't read gets a word back, never silence; the words (a caption, a forwarded text) still go on. A file is
      // read only when the person sends it as theirs: not inside a forwarded message, and not again when its message is edited.
      const lines: string[] = [];
      let read: FilesRead = noFiles;
      if (files.length > 0) {
        if (from !== null) lines.push(forwardedFilesNotRead);
        else if (message.via_bot) lines.push(viaBotFilesNotRead);
        else if (edited) {
          if (text.trim() === "") lines.push(editedFilesNotRead);
        } else read = await readFilesOf(files);
      }
      if (read.refusal) lines.push(read.refusal);
      if (read.notKept) lines.push(read.notKept);
      // A file that couldn't be read would fail the same way at the next start: the message is handled now, whatever its turn comes to.
      if (read.readFailed) await state.markHandled(update.update_id);
      for (const line of lines) await notice(message.chat.id, line);
      // Nothing left to answer: no words, and every file was refused.
      if (text.trim() === "" && read.parts.length === 0) {
        stopTyping();
        return;
      }
      const shown = outsideContent ? `[The person forwarded ${outsideContent}:] ${text}` : edited ? `[The person edited an earlier message to:] ${text}` : text;
      const first = outsideContent ? forwardedPart(shown, outsideContent) : firstPartOf(shown, read);
      return { turn: options.onMessage({ content: [first, ...read.parts], sentAt: new Date((message.edit_date ?? message.date) * 1000), edited, outsideContent: outsideContent ?? read.outsideContent }).finally(stopTyping) };
    } catch (error) {
      stopTyping();
      throw error;
    }
  }

  /**
   * A message's files: read for the AI, refused by what Telegram says of them before any download, and kept in the files
   * folder. A download that fails is logged by step and kind only: its address carries the bot's token, which nothing may record.
   */
  function readFilesOf(files: readonly NamedFile[]): Promise<FilesRead> {
    const claimed: ClaimedFile[] = files.map((file) => ({
      name: file.name,
      mediaType: file.mediaType,
      size: file.size,
      fetchBytes: async () => {
        try {
          return await api.downloadFile(await api.getFile(file.fileId), attachmentLimits.fileBytes);
        } catch (error) {
          console.error(`surehand_telegram_download_failed: ${error instanceof TelegramError ? `${error.method} ${error.kind}` : "failed"}`);
          throw error;
        }
      },
    }));
    return readAndKeepFiles(claimed, { reading: { oversizePicture: "send_as_photo" }, where: options.attachments, at: now() });
  }

  /** Tells the person a line as written, on their chat: a file's name in it, such as `_draft_.md`, is never read as Markdown. */
  async function notice(chatId: number, line: string): Promise<void> {
    await state.queue({ id: randomBytes(9).toString("base64url"), chatId, html: plainHtml(line), plain: line } satisfies Outgoing);
    await flush();
  }

  async function tryPairing(from: TelegramUser, chatId: number, text: string): Promise<void> {
    const sent = /^\/start\s+([A-Za-z0-9_-]{1,64})$/.exec(text.trim())?.[1];
    const attempt = tryPairingCode(await state.pairing(), sent, now());
    // Wrong codes are counted: past a few, the code is spent, and a new one has to be made on the computer.
    if (attempt.kind === "wrong") await state.setPairing(attempt.remaining);
    if (attempt.kind !== "paired") return;
    owner = { userId: from.id, chatId, pairedAt: now().toISOString(), botName: bot?.username ?? "" };
    await state.setOwner(owner);
    await state.setPairing(null);
    await tell("Paired: this chat is now your hubnx Agent. Only you can talk to it here.");
  }

  /** A tap on a card's button (the one sender check has passed): the shared rules judge it, and Telegram says what came of it. */
  async function handleTap(callbackId: string, data: string, chatId: number, messageId: number): Promise<void> {
    const pressed = cards.press(data, { chatId, messageId });
    await api.answerCallback(callbackId, pressed.said).catch(() => undefined);
  }

  /** A card's lines as Telegram's HTML. */
  function cardHtml(lines: readonly CardLine[]): string {
    return lines.map(lineHtml).join("\n\n");
  }
  function lineHtml(line: CardLine): string {
    switch (line.kind) {
      case "title":
        return `<b>${plainHtml(line.text)}</b>`;
      case "values":
        return valuesHtml(line.text);
      case "plain":
        return plainHtml(line.text);
      case "warning":
        return `⚠ ${plainHtml(line.text)}`;
      case "code":
        return `<pre>${plainHtml(line.text)}</pre>`;
      case "recipient":
        return `To: <b>${plainHtml(line.address)}</b>`;
      case "item":
        return `${line.number}. <b>${plainHtml(line.summary)}</b>${line.lead ? `\n${plainHtml(line.lead)}` : ""}${line.content ? `\n<pre>${plainHtml(line.content)}</pre>` : ""}${line.facts ? `\n${plainHtml(line.facts)}` : ""}`;
    }
  }

  /** Asks the person on their private chat, with buttons; resolves with their tap, or "no" when the ask is withdrawn. */
  const askPerson = (card: AskedCard, signal: AbortSignal, asking?: Asking): Promise<PersonAnswer> =>
    cards.ask(card, signal, asking, (cardId) => {
      const to = owner;
      if (!to) throw new Error("Telegram isn't paired with anyone yet, so nobody can be asked");
      const layout = cardLayout(card, { longestContent: longestCardContent, longestBatchItem });
      const buttons = (rows: readonly (readonly ChoiceButton[])[]): InlineButton[][] => rows.map((row) => row.map((button) => ({ text: button.text, callback_data: choiceData(cardId, button.choice) })));
      const html = cardHtml(layout.lines);
      return {
        offered: choicesOf(layout.rows),
        whole: { text: cardHtml(layout.linesOnceWhole), formatted: true, buttons: buttons(layout.rowsOnceWhole) },
        wholeOffered: choicesOf(layout.rowsOnceWhole),
        send: async () => ({ chatId: to.chatId, messageId: await sendNow(to.chatId, html, htmlToPlain(html), { buttons: buttons(layout.rows), ...(asking?.silent ? { silent: true } : {}) }) }),
      };
    });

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
    canAsk: () => owner !== null && cards.canAsk(),
    answeredElsewhere: cards.answeredElsewhere,
    tell,
    closing: cards.closing,
    settleCard: cards.settle,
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
    lateBy: (sentAt: Date) => lateBy(sentAt, now()),
    async stop(): Promise<void> {
      stopping.abort();
      // A card still waiting is withdrawn (its turn has been stopped first, so this isn't recorded as the person's no).
      cards.stop();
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
export function telegramChannelMaker(options: { readonly dataFolder: string; readonly token: string; readonly attachments: Omit<WhereToSave, "dataFolder">; readonly onProblem: (text: string) => void; readonly base?: string }): ChannelMaker {
  return (answer, askAgain) => telegramChannel({ api: telegramApi(options.token, options.base ? { base: options.base } : {}), state: telegramState(options.dataFolder), attachments: { dataFolder: options.dataFolder, ...options.attachments }, onMessage: answer, onAskAgain: askAgain, onProblem: options.onProblem });
}
// Checked here, so a change that breaks the contract fails where it's made.
telegramChannel satisfies (options: TelegramChannelOptions) => Channel;

/** A card's text without its tags, and with what HTML escaped shown as itself (`a < b`, never `a &lt; b`). */
function htmlToPlain(html: string): string {
  return html.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}
