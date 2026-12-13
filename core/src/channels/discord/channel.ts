// The Discord channel (docs/decisions/0.3-features.md › 3), on the shape of Telegram's (../telegram/channel.ts): the
// person's own bot, connected from their computer through the Gateway, answering only the person it was paired with in
// their direct-message chat. One sender check comes first for every event: a message, an edit, a button press. Cards,
// pairing, replies and settling are the shared ones (../asked-cards.ts, ../card-layout.ts, ../pairing.ts,
// ../split-reply.ts); this file is only how Discord receives and shows them.

import { setImmediate } from "node:timers/promises";
import type { AskedCard, PersonAnswer } from "../../agent/guard.ts";
import { askedCards } from "../asked-cards.ts";
import { attachmentLimits, type ClaimedFile } from "../attachments.ts";
import { cardLayout, choiceData, choicesOf, type ChoiceButton } from "../card-layout.ts";
import { lateBy, receiptOneLine, type AskedAgain, type Asking, type Channel, type ChannelMaker, type IncomingMessage, type MessageOutcome, type TellExtras } from "../channel.ts";
import { firstPartOf, forwardedFilesNotRead, forwardedPart, readAndKeepFiles, type FilesRead } from "../message-files.ts";
import { editsInOrder, sendPacing } from "../pacing.ts";
import { looksLikeTypedCode, tryPairingCode, typedCodeFrom } from "../pairing.ts";
import type { WhereToSave } from "../saved-attachments.ts";
import { replyWithTail } from "../split-reply.ts";
import { DiscordError, discordApi, discordProblem, type DiscordApi, type DiscordAttachment, type DiscordButton, type DiscordInteraction, type DiscordMessage, type DiscordUser } from "./api.ts";
import { cardMarkdown, codeBlock, discordReplyFormat, longestMessage, plainMarkdown } from "./format.ts";
import { directMessagesIntent, discordGateway, type DiscordGateway, type GatewayEvents } from "./gateway.ts";
import { discordState, type DiscordState, type Owner } from "./state.ts";

export type DiscordChannelOptions = {
  readonly api: DiscordApi;
  readonly state: DiscordState;
  /** Makes the Gateway connection for the events it is given: the token stays with whoever makes it, never in this channel. */
  readonly gateway: (events: GatewayEvents) => DiscordGateway;
  /**
   * The person's message; resolves when the turn it started or joined has ended, and what was made of it. Stop the
   * channel after these have settled and each one's mark is written by then.
   */
  readonly onMessage: (message: IncomingMessage) => Promise<MessageOutcome>;
  /** A problem the person must see outside Discord (the app's window, the command's output), in plain words. */
  readonly onProblem: (text: string) => void;
  /** "Ask me again" pressed on a card that got no answer: a fresh card for the same call (running/conversation.ts). */
  readonly onAskAgain?: (callId: string) => Promise<AskedAgain>;
  /** Where a file the person sends is kept (the files folder's "From chats"), so the agent can use it again. */
  readonly attachments: WhereToSave;
  readonly now?: () => Date;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Between one message and the next in a chat; Discord allows about five in five seconds, and we keep well under. */
  readonly sendGapMs?: number;
};

const typingEveryMs = 8_000;
/** The most messages fetched from the chat to answer what came while disconnected. */
const mostCaughtUp = 50;
/** The most message ids remembered, to answer none twice. */
const mostRemembered = 200;
/** A card fits one message with room to spare; if it doesn't at the first size, it's shown shorter. */
const cardSizes = [
  { longestContent: 900, longestBatchItem: 250 },
  { longestContent: 250, longestBatchItem: 60 },
] as const;
const roomLeftOnCard = 100;
/** "Show all" sends a card's text in code blocks of this many characters, with room for the fence. */
const wholeTextPart = 1_800;
// Said for what Discord sends that isn't read, so a sticker or a forwarded file is never met with silence.
const stickersNotRead = "hubnx Agent doesn't read stickers: please type it.";
const tooLongForDiscord = "The rest is too long for Discord: read it in hubnx Agent's window on your computer, and answer it there.";
/** As cards say where they were answered: "answered on Discord". */
const channelName = "Discord";
/** Message types that are a person's words: a message, and a reply to one. */
const typedByPerson = new Set([0, 19]);

/** Where a card is shown: its chat and message. */
type CardHandle = { readonly channelId: string; readonly messageId: string };

export function discordChannel(options: DiscordChannelOptions) {
  const { api, state } = options;
  const now = options.now ?? (() => new Date());
  const stopping = new AbortController();
  const sleep = options.sleep ?? ((ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  }));
  let bot: DiscordUser | null = null;
  let owner: Owner | null = null;
  const pacing = sendPacing(options.sendGapMs ?? 1_000);
  let outgoing: Promise<void> = Promise.resolve();
  // Card edits not yet sent: closing waits for them, so a card still waiting says hubnx Agent was closed before the process ends.
  const editing = new Set<Promise<void>>();
  let connected = false;
  // Messages (and edits) already passed on, so a message that comes both through the Gateway and from the chat's
  // history after a reconnect is answered once.
  const remembered = new Set<string>();

  const failed = (what: string) => (error: unknown) => options.onProblem(`${what} (${error instanceof Error ? error.message : "it failed"}).`);

  /** Sends one message now, paced and paused for Discord's waits; one more try after a network or server failure. */
  async function sendNow(channelId: string, content: string, sending: { readonly buttons?: readonly (readonly DiscordButton[])[]; readonly silent?: boolean } = {}): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      const wait = pacing.waitMs();
      if (wait > 0) await sleep(wait, stopping.signal);
      pacing.sent();
      try {
        return (await api.sendMessage(channelId, content, sending)).id;
      } catch (error) {
        if (!(error instanceof DiscordError) || attempt >= 4) throw error;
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
   * sends and waiting out Discord's "too many requests"; a last refusal said, never dropped silently.
   */
  const editCard = editsInOrder<string, { readonly channelId: string; readonly content: string; readonly buttons?: readonly (readonly DiscordButton[])[] }>(async (messageId, edit, isNewest) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = pacing.waitMs();
      if (wait > 0) await sleep(wait, stopping.signal);
      // A newer edit came while this one waited: it's the one to send.
      if (!isNewest()) return;
      pacing.sent();
      try {
        await api.editMessage(edit.channelId, messageId, edit.content, edit.buttons ? { buttons: edit.buttons } : {});
        return;
      } catch (error) {
        if (error instanceof DiscordError && error.kind === "rate_limited") {
          pacing.pauseFor(error.retryAfterSeconds ?? 1);
          continue;
        }
        if (attempt === 3 || !(error instanceof DiscordError) || !(error.kind === "network" || error.kind === "server")) break;
      }
    }
    options.onProblem("A card on Discord couldn't be updated; the window shows how it ended.");
  });

  /** Every card this channel has asked and not yet seen ended: the shared rules (../asked-cards.ts), drawn and pressed here. */
  const cards = askedCards<CardHandle, readonly (readonly DiscordButton[])[]>(
    {
      channelName,
      edit: (handle, edit) => {
        const sent = editCard(handle.messageId, { channelId: handle.channelId, content: edit.formatted ? edit.text : plainMarkdown(edit.text), ...(edit.buttons ? { buttons: edit.buttons } : {}) });
        editing.add(sent);
        void sent.then(() => editing.delete(sent));
      },
      same: (a, b) => a.channelId === b.channelId && a.messageId === b.messageId,
      askAgainButtons: (data) => [[{ text: "Ask me again", customId: data, style: "secondary" }]],
      wholeText: {
        partSize: wholeTextPart,
        send: async (handle, part) => void (await sendNow(handle.channelId, codeBlock(part))),
        sayTooLong: async (handle) => void (await sendNow(handle.channelId, plainMarkdown(tooLongForDiscord))),
      },
    },
    { onProblem: options.onProblem, ...(options.onAskAgain ? { onAskAgain: options.onAskAgain } : {}) },
  );

  const isOwner = (userId: string | undefined, channelId: string | undefined) => owner !== null && userId !== undefined && userId === owner.userId && channelId === owner.channelId;

  /** Sends what the person is told, in order with the rest; a receipt goes under it as one plain line. A failure is said, never silent. */
  function tell(markdown: string, extras?: TellExtras): Promise<void> {
    if (!owner) return Promise.reject(new Error("Discord isn't paired with anyone yet"));
    const channelId = owner.channelId;
    const parts = replyWithTail(markdown, extras?.receipt ? receiptOneLine(extras.receipt) : undefined, discordReplyFormat);
    const sent = outgoing.then(async () => {
      let lost = 0;
      for (const part of parts) {
        try {
          await sendNow(channelId, part.rich, extras?.delivery?.silent ? { silent: true } : {});
        } catch (error) {
          lost++;
          options.onProblem(`A reply couldn't be sent to Discord (${error instanceof DiscordError ? error.kind : "it failed"}); it's kept in hubnx Agent's log.`);
        }
      }
      return lost;
    });
    outgoing = sent.then(() => undefined, () => undefined);
    return sent.then(() => undefined);
  }

  // Updates are taken one at a time, in order (five wrong codes at once must count as five); a turn they start runs on,
  // and its message is marked answered when it ends, so a message whose turn a close cut short is fetched again
  // from the chat at the next start.
  let handling: Promise<void> = Promise.resolve();
  // Marks being written for turns that have ended: closing waits for these, never for a turn still running.
  const marking = new Set<Promise<void>>();

  /** `answered`: the message's turn, ended; the message is marked as handled when its outcome says so. */
  type Taken = { readonly messageId: string; readonly outcome: Promise<MessageOutcome> };

  function enqueue(work: () => Promise<Taken | void>): void {
    handling = handling.then(async () => {
      try {
        const taken = await work();
        if (!taken) return;
        const mark = () => {
          const marked = state.markAnswered(taken.messageId).catch(failed("A Discord message couldn't be marked as answered"));
          marking.add(marked);
          void marked.then(() => marking.delete(marked));
          return marked;
        };
        void taken.outcome.then(
          (outcome) => (outcome === "answered" ? mark() : undefined),
          (error: unknown) => {
            failed("A Discord message couldn't be handled")(error);
            return mark();
          },
        );
      } catch (error) {
        failed("A Discord message couldn't be handled")(error);
      }
    });
  }

  /** What the Gateway says, in the order it comes. A press is answered at once, apart from the rest: Discord gives 3 seconds. */
  function onDispatch(name: string, data: unknown): void {
    if (name === "INTERACTION_CREATE") {
      void handlePress(data as DiscordInteraction).catch(failed("A button press on Discord couldn't be answered"));
      return;
    }
    if (name === "READY") {
      bot = (data as { user: DiscordUser }).user;
      // A fresh session, so what came while disconnected was never sent: fetched from the chat.
      void catchUp().catch(failed("Discord messages sent while hubnx Agent was away couldn't be fetched"));
      return;
    }
    if (name === "MESSAGE_CREATE") enqueue(() => handleMessage(data as DiscordMessage, "sent"));
    else if (name === "MESSAGE_UPDATE") enqueue(() => handleMessage(data as DiscordMessage, "edited"));
    // Anything else (a reaction, a typing notice) is not asked for, and would count for nothing if it came.
  }

  /** Answers the messages the person sent while hubnx Agent was disconnected, oldest first, each with its age said. */
  async function catchUp(): Promise<void> {
    const person = owner;
    const after = await state.lastMessageId();
    if (!person || after === null) return;
    for (const message of await api.messagesAfter(person.channelId, after, mostCaughtUp)) enqueue(() => handleMessage(message, "sent"));
  }

  /** One message: the person's own words, after the one check. */
  async function handleMessage(message: DiscordMessage, kind: "sent" | "edited"): Promise<Taken | void> {
    const { author } = message;
    // The one check, first: no download, model call or reply before it. Our own messages come back through the
    // Gateway too, and a bot's words are never the person's.
    if (!author || author.bot === true || author.id === bot?.id || message.guild_id !== undefined) return;
    if (!owner) {
      await tryPairing(author, message);
      return;
    }
    if (!isOwner(author.id, message.channel_id)) return; // A stranger: ignored, without a word.
    // An edit that is only Discord adding a link preview carries no new words.
    if (kind === "edited" && (!message.edited_timestamp || message.content === undefined)) return;
    const key = `${message.id}:${message.edited_timestamp ?? ""}`;
    if (remembered.has(key)) return;
    remembered.add(key);
    for (const old of [...remembered].slice(0, Math.max(0, remembered.size - mostRemembered))) remembered.delete(old);
    const consumed = (): Taken => ({ messageId: message.id, outcome: Promise.resolve("answered") });
    if (message.type !== undefined && !typedByPerson.has(message.type)) return consumed();
    // A forwarded message is someone else's words: outside content, never the person's instruction.
    const forwarded = message.message_snapshots?.[0]?.message;
    const written = forwarded ? (forwarded.content ?? "") : (message.content ?? "");
    // What isn't read gets a word back, never silence; the words (a caption, a forwarded text) still go on.
    const notRead: string[] = [];
    if ((message.sticker_items?.length ?? 0) > 0) notRead.push(stickersNotRead);
    if ((forwarded?.attachments?.length ?? 0) > 0) notRead.push(forwardedFilesNotRead);
    // An edit's files were read when the message was first sent; only its new words are read again.
    const files = kind === "sent" && !forwarded ? (message.attachments ?? []) : [];
    const channelId = message.channel_id;
    // "Typing" while hubnx Agent works, not while it waits for the person's press.
    const typing = setInterval(() => void (cards.waitingCount() === 0 ? api.sendTyping(channelId).catch(() => undefined) : undefined), typingEveryMs);
    void api.sendTyping(channelId).catch(() => undefined);
    const stopTyping = () => clearInterval(typing);
    try {
      const read = await readFilesOf(files);
      // A file that couldn't be read would fail the same way at the next start: the message is handled now, whatever its turn comes to.
      if (read.readFailed) await state.markAnswered(message.id);
      if (read.refusal) notRead.push(read.refusal);
      for (const line of notRead) await tell(plainMarkdown(line));
      if (read.notKept) await tell(plainMarkdown(read.notKept));
      const words = written.trim();
      // Nothing left to answer: no words, and every file was refused.
      if (words === "" && read.parts.length === 0) {
        stopTyping();
        return consumed();
      }
      const forwardedNamed = "a forwarded message";
      const outsideContent = forwarded ? forwardedNamed : read.outsideContent;
      const shown = forwarded ? `[The person forwarded a message:] ${words}` : kind === "edited" ? `[The person edited an earlier message to:] ${words}` : words;
      const sentAt = new Date(Date.parse((kind === "edited" ? message.edited_timestamp : message.timestamp) ?? "") || now().getTime());
      const first = forwarded ? forwardedPart(shown, forwardedNamed) : firstPartOf(shown, read);
      return { messageId: message.id, outcome: options.onMessage({ content: [first, ...read.parts], sentAt, edited: kind === "edited", outsideContent }).finally(stopTyping) };
    } catch (error) {
      stopTyping();
      throw error;
    }
  }

  /**
   * A message's files: read for the AI, refused by their claims before any download, and kept in the files folder. A
   * download that fails is logged by kind only: the address is a signed link that nothing may record.
   */
  function readFilesOf(files: readonly DiscordAttachment[]): Promise<FilesRead> {
    const claimed: ClaimedFile[] = files.map((file) => ({
      name: file.filename,
      mediaType: file.content_type ?? "",
      size: file.size,
      fetchBytes: () =>
        api.downloadAttachment(file, attachmentLimits.fileBytes).catch((error: unknown) => {
          console.error(`surehand_discord_download_failed: ${error instanceof DiscordError ? error.kind : "failed"}`);
          throw error;
        }),
    }));
    return readAndKeepFiles(claimed, { reading: { oversizePicture: "send_smaller" }, where: options.attachments, at: now() });
  }

  /** The person sends the code the computer shows: the shared rule (../pairing.ts) says whether that pairs them. */
  async function tryPairing(from: DiscordUser, message: DiscordMessage): Promise<void> {
    const content = message.content ?? "";
    const attempt = tryPairingCode(await state.pairing(), looksLikeTypedCode(content) ? typedCodeFrom(content) : undefined, now());
    // Wrong codes are counted: past a few, the code is spent, and a new one has to be made on the computer.
    if (attempt.kind === "wrong") await state.setPairing(attempt.remaining);
    if (attempt.kind !== "paired") return;
    owner = { userId: from.id, channelId: message.channel_id, pairedAt: now().toISOString(), botName: bot?.username ?? "", userName: from.username };
    await state.setOwner(owner);
    await state.setPairing(null);
    // Nothing the person said before this is ever fetched and answered later.
    await state.markAnswered(message.id);
    await tell("Paired: this chat is now your hubnx Agent. Only you can talk to it here.");
  }

  /**
   * A press on a card's button. Only the paired person's press, in their own chat, is looked at; the shared rules
   * (../asked-cards.ts) judge it, and Discord is answered at once, before the card is edited: it gives 3 seconds, then
   * shows the person "This interaction failed".
   */
  async function handlePress(press: DiscordInteraction): Promise<void> {
    if (press.type !== 3) return;
    const messageId = press.message?.id;
    const channelId = press.channel_id ?? press.message?.channel_id;
    if (!isOwner(press.user?.id ?? press.member?.user?.id, channelId) || !messageId) {
      // A stranger's press counts for nothing; Discord is still answered, so nothing looks broken to them.
      await api.answerInteraction(press, { kind: "nothing" });
      return;
    }
    const pressed = cards.press(press.data?.custom_id ?? "", { channelId: channelId!, messageId });
    await api.answerInteraction(press, pressed.kind === "refused" ? { kind: "private_line", text: pressed.said } : { kind: "nothing" });
  }

  /** Asks the person in their chat, with buttons; resolves with their press, or "no" when the ask is withdrawn. */
  const askPerson = (card: AskedCard, signal: AbortSignal, asking?: Asking): Promise<PersonAnswer> =>
    cards.ask(card, signal, asking, (cardId) => {
      const to = owner;
      if (!to) throw new Error("Discord isn't paired with anyone yet, so nobody can be asked");
      // At the first size if it fits one message, else shorter; never a card cut off by Discord's own limit.
      const drawn = cardSizes.map((size) => cardLayout(card, size)).find((layout) => cardMarkdown(layout.lines).length <= longestMessage - roomLeftOnCard && cardMarkdown(layout.linesOnceWhole).length <= longestMessage - roomLeftOnCard);
      if (!drawn) throw new Error("This card is too long to show on Discord: answer it in hubnx Agent on your computer.");
      const buttons = (rows: readonly (readonly ChoiceButton[])[]): DiscordButton[][] => rows.map((row) => row.map((button) => ({ text: button.text, customId: choiceData(cardId, button.choice), style: button.choice === "yes_once" ? "primary" : "secondary" })));
      return {
        offered: choicesOf(drawn.rows),
        whole: { text: cardMarkdown(drawn.linesOnceWhole), formatted: true, buttons: buttons(drawn.rowsOnceWhole) },
        wholeOffered: choicesOf(drawn.rowsOnceWhole),
        send: async () => ({ channelId: to.channelId, messageId: await sendNow(to.channelId, cardMarkdown(drawn.lines), { buttons: buttons(drawn.rows), ...(asking?.silent ? { silent: true } : {}) }) }),
      };
    });

  const gateway = options.gateway({
    onDispatch,
    onConnection: (up) => {
      connected = up;
    },
    onProblem: options.onProblem,
  });

  return {
    name: channelName,
    askPerson,
    // A card is shown where it can be answered: a press is only heard while the connection is up.
    canAsk: () => owner !== null && connected && cards.canAsk(),
    answeredElsewhere: cards.answeredElsewhere,
    tell,
    closing: cards.closing,
    settleCard: cards.settle,
    /** Starts the channel: checks the token (a refusal said in plain words) and connects; the Gateway comes back on its own after a drop. */
    async start(): Promise<void> {
      bot = await api.getMe().catch((error: unknown) => {
        throw new Error(discordProblem(error));
      });
      owner = await state.owner();
      gateway.start();
    },
    /** The one-time code to show on the computer: the person sends it to the bot as a message; one use, ten minutes. */
    async pairingCode(): Promise<{ readonly code: string; readonly expiresAt: string }> {
      const pairing = await state.newPairing(now());
      return { code: pairing.code, expiresAt: pairing.expiresAt };
    },
    paired: () => owner,
    /** The bot as Discord names it (its id is also its application's, which the invitation to a server needs). */
    bot: () => bot,
    /** Whether the Gateway is up now. */
    connected: () => connected,
    lateBy: (sentAt: Date) => lateBy(sentAt, now()),
    async stop(): Promise<void> {
      stopping.abort();
      // A card still waiting is withdrawn (its turn has been stopped first, so this isn't recorded as the person's no).
      cards.stop();
      await gateway.stop();
      await handling;
      // A turn that ended before this was called starts its mark a few promise steps later: one turn of the event
      // loop lets every such step run, so its mark is among those waited for.
      await setImmediate();
      await Promise.all(marking);
      await outgoing;
      await Promise.all(editing);
    },
  };
}

export type DiscordChannel = ReturnType<typeof discordChannel>;

/**
 * The person's own bot as a channel of the running hubnx Agent (running/start.ts); `base` is for a stand-in's address.
 * The token goes to the Gateway and the API and nowhere else.
 */
export function discordChannelMaker(options: { readonly dataFolder: string; readonly token: string; readonly attachments: Omit<WhereToSave, "dataFolder">; readonly onProblem: (text: string) => void; readonly base?: string }): ChannelMaker {
  return (answer, askAgain) => {
    const api = discordApi(options.token, options.base ? { base: options.base } : {});
    return discordChannel({
      api,
      state: discordState(options.dataFolder),
      gateway: (events) => discordGateway({ token: options.token, address: () => api.gatewayAddress(), intents: directMessagesIntent, ...events }),
      attachments: { dataFolder: options.dataFolder, ...options.attachments },
      onMessage: answer,
      onAskAgain: askAgain,
      onProblem: options.onProblem,
    });
  };
}
// Checked here, so a change that breaks the contract fails where it's made.
discordChannel satisfies (options: DiscordChannelOptions) => Channel;
