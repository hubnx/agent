// Discord's REST API, over fetch, just what hubnx Agent uses (docs/decisions/0.3-features.md › 3). The token travels
// only in the Authorization header, so no address or error text from here carries it; errors carry the method's name and
// the kind of failure only, and Discord's own words are never shown as a reason (docs/port/telegram.md: Telegram's
// token leaked through file links in OpenClaw's logs, and its error text was once read as a verdict).

import { bytesUpTo } from "../capped-body.ts";

export type DiscordUser = { readonly id: string; readonly username: string; readonly bot?: boolean };

/**
 * A file on a message. Its `url` is a signed address on Discord's CDN: it carries no bot token, but its signature is the
 * only thing that lets anyone fetch the file, so it is never logged, receipted or put in an error line.
 */
export type DiscordAttachment = {
  readonly id: string;
  readonly filename: string;
  /** In bytes, as Discord says: checked before the download, and the download is cut off at the limit whatever this says. */
  readonly size: number;
  readonly url: string;
  /** Absent on some files; a voice message is "audio/ogg". */
  readonly content_type?: string;
};

/** A message as Discord sends it, with only the fields hubnx Agent reads. Ids are strings: they don't fit a JS number. */
export type DiscordMessage = {
  readonly id: string;
  readonly channel_id: string;
  readonly author?: DiscordUser;
  readonly content?: string;
  readonly timestamp?: string;
  readonly edited_timestamp?: string | null;
  /** 0 is a message, 19 a reply to one; the rest are Discord's own notices (a pin, a call). */
  readonly type?: number;
  /** Set on a message in a server; the person's direct messages with the bot have none. */
  readonly guild_id?: string;
  readonly attachments?: readonly DiscordAttachment[];
  readonly sticker_items?: readonly unknown[];
  /** A forwarded message: what was forwarded, whose words they are (not the person's own). */
  readonly message_snapshots?: readonly { readonly message: { readonly content?: string; readonly attachments?: readonly DiscordAttachment[] } }[];
};

/** A press on a message component (a button), as Discord sends it through the Gateway. */
export type DiscordInteraction = {
  readonly id: string;
  /** Answers this one interaction for 15 minutes; as private as the token for that time, never logged. */
  readonly token: string;
  /** 3 is a message component; hubnx Agent has no other kind. */
  readonly type: number;
  readonly channel_id?: string;
  /** Who pressed: `user` in a direct message, `member.user` in a server. */
  readonly user?: DiscordUser;
  readonly member?: { readonly user?: DiscordUser };
  readonly message?: { readonly id: string; readonly channel_id?: string };
  readonly data?: { readonly custom_id?: string };
};

/** A button on a message: at most 80 characters of label, and the data it carries back (at most 100). */
export type DiscordButton = { readonly text: string; readonly customId: string; readonly style: "primary" | "secondary" };

/** What a press is answered with, within 3 seconds: nothing visible (the card is edited next), or a line only the presser sees. */
export type InteractionAnswer = { readonly kind: "nothing" } | { readonly kind: "private_line"; readonly text: string };

export type DiscordApi = {
  /** The bot itself; also how a token is checked. */
  getMe(): Promise<DiscordUser>;
  /** Where the Gateway is. */
  gatewayAddress(): Promise<string>;
  /** `silent`: delivered without a sound. Link previews are off on every message, and nothing is ever mentioned. */
  sendMessage(channelId: string, content: string, options?: { readonly buttons?: readonly (readonly DiscordButton[])[]; readonly silent?: boolean }): Promise<DiscordMessage>;
  /** An edited card loses its buttons, unless `buttons` gives the ones it keeps ("Ask me again", a yes once shown in full). */
  editMessage(channelId: string, messageId: string, content: string, options?: { readonly buttons?: readonly (readonly DiscordButton[])[] }): Promise<void>;
  answerInteraction(interaction: Pick<DiscordInteraction, "id" | "token">, answer: InteractionAnswer): Promise<void>;
  sendTyping(channelId: string): Promise<void>;
  /** The messages in a chat after this one (oldest first, at most `limit`): what came while hubnx Agent wasn't connected. */
  messagesAfter(channelId: string, messageId: string, limit: number): Promise<DiscordMessage[]>;
  /**
   * A file's bytes, from Discord's CDN only, sent without the bot's token (the address is the proof), and cut off at
   * `mostBytes` however large Discord said it was. Throws a `DiscordError`: its text never carries the address.
   */
  downloadAttachment(attachment: Pick<DiscordAttachment, "url">, mostBytes: number): Promise<Uint8Array>;
};

/** A failed call, for deciding what to do; never the token, never Discord's text as a reason. */
export class DiscordError extends Error {
  readonly method: string;
  readonly kind: "unauthorized" | "rate_limited" | "rejected" | "server" | "network";
  readonly retryAfterSeconds: number | null;

  constructor(method: string, kind: DiscordError["kind"], retryAfterSeconds: number | null = null) {
    super(`Discord ${method}: ${kind}${retryAfterSeconds !== null ? ` (wait ${retryAfterSeconds} s)` : ""}`);
    this.name = "DiscordError";
    this.method = method;
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A failed call to Discord in plain words, for the person: never a code, never the token. */
export function discordProblem(error: unknown): string {
  if (!(error instanceof DiscordError)) return error instanceof Error ? error.message : "Discord couldn't be used";
  switch (error.kind) {
    case "unauthorized":
      return "Discord refused the bot's token: check it on the Bot page of the developer portal (it may have been reset), then connect again";
    case "network":
      return "hubnx Agent couldn't reach Discord: check the internet connection, then try again";
    case "rate_limited":
      return "Discord asked hubnx Agent to wait a moment: try again shortly";
    case "server":
      return "Discord is having trouble right now: try again in a few minutes";
    case "rejected":
      return "Discord refused the request";
  }
}

/** Discord's three-part bot token: a base64 id, a time, a signature. Anything else is a slip while pasting. */
export function looksLikeDiscordToken(token: string): boolean {
  return /^[\w-]{18,}\.[\w-]{5,}\.[\w-]{25,}$/.test(token);
}

/** Where Discord keeps the files people send: a message's file address is fetched only from here, never from elsewhere. */
const cdnOrigins: readonly string[] = ["https://cdn.discordapp.com", "https://media.discordapp.net"];

const userAgent = "DiscordBot (https://agent.hubnx.com, 0.3)";
const buttonStyles = { primary: 1, secondary: 2 } as const;
/** Discord: the label's longest, in characters. */
const longestLabel = 80;
// Message flags: 4 is "no link previews" (a preview is a fetch of a link nobody approved, by Discord's servers),
// 4096 is "no notification sound", and 64 is "only the presser sees it".
const noPreviews = 1 << 2;
const noSound = 1 << 12;
const onlyThePresser = 1 << 6;

function componentsOf(rows: readonly (readonly DiscordButton[])[]) {
  return rows.map((row) => ({
    type: 1,
    components: row.map((button) => ({ type: 2, style: buttonStyles[button.style], label: Array.from(button.text).slice(0, longestLabel).join(""), custom_id: button.customId })),
  }));
}

export function discordApi(token: string, options: { readonly base?: string; readonly fetch?: typeof fetch } = {}): DiscordApi {
  if (!looksLikeDiscordToken(token)) throw new Error("That doesn't look like a Discord bot token (three parts joined by dots, from the Bot page of the developer portal)");
  const base = options.base ?? "https://discord.com/api/v10";
  const send = options.fetch ?? fetch;
  // A stand-in serves its files from its own address; Discord's are on its CDN.
  const fileOrigins = options.base ? [new URL(options.base).origin] : cdnOrigins;

  async function call<T>(method: string, path: string, init: { readonly verb: "GET" | "POST" | "PATCH"; readonly body?: Record<string, unknown>; readonly authorized?: boolean }): Promise<T> {
    let response: Response;
    try {
      response = await send(`${base}${path}`, {
        method: init.verb,
        headers: { ...(init.authorized === false ? {} : { authorization: `Bot ${token}` }), ...(init.body ? { "content-type": "application/json" } : {}), "user-agent": userAgent },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        redirect: "error",
      });
    } catch {
      throw new DiscordError(method, "network");
    }
    if (response.status === 204) return undefined as T;
    let answer: unknown = null;
    try {
      answer = await response.json();
    } catch {
      // No body: the status alone says what it was.
    }
    if (response.ok) return answer as T;
    if (response.status === 401) throw new DiscordError(method, "unauthorized");
    if (response.status === 429) {
      const wait = (answer as { retry_after?: unknown } | null)?.retry_after ?? Number(response.headers.get("retry-after"));
      throw new DiscordError(method, "rate_limited", typeof wait === "number" && Number.isFinite(wait) && wait > 0 ? wait : 1);
    }
    throw new DiscordError(method, response.status >= 500 ? "server" : "rejected");
  }

  async function download(attachment: Pick<DiscordAttachment, "url">, mostBytes: number): Promise<Uint8Array> {
    const method = "downloadAttachment";
    let address: URL;
    try {
      address = new URL(attachment.url);
    } catch {
      throw new DiscordError(method, "rejected");
    }
    if (!fileOrigins.includes(address.origin)) throw new DiscordError(method, "rejected");
    let response: Response;
    try {
      // No Authorization header: the signed address is the proof, and the bot's token goes nowhere but Discord's API.
      response = await send(address, { method: "GET", headers: { "user-agent": userAgent }, redirect: "error" });
    } catch {
      throw new DiscordError(method, "network");
    }
    if (!response.ok) throw new DiscordError(method, response.status === 429 ? "rate_limited" : response.status >= 500 ? "server" : "rejected");
    const bytes = await bytesUpTo(response, mostBytes);
    if (bytes === "too_big") throw new DiscordError(method, "rejected");
    if (bytes === "broken") throw new DiscordError(method, "network");
    return bytes;
  }

  // Mentions are never made from words in a message (an email's subject that says @everyone): nothing is pinged.
  const noMentions = { allowed_mentions: { parse: [] } };

  return {
    getMe: () => call<DiscordUser>("getMe", "/users/@me", { verb: "GET" }),
    gatewayAddress: async () => (await call<{ url: string }>("gatewayAddress", "/gateway/bot", { verb: "GET" })).url,
    sendMessage: (channelId, content, sendOptions = {}) =>
      call<DiscordMessage>("sendMessage", `/channels/${encodeURIComponent(channelId)}/messages`, {
        verb: "POST",
        body: { content, ...noMentions, flags: noPreviews | (sendOptions.silent ? noSound : 0), ...(sendOptions.buttons ? { components: componentsOf(sendOptions.buttons) } : {}) },
      }),
    editMessage: async (channelId, messageId, content, editOptions = {}) => {
      // Without `components` an edited card would keep its old buttons.
      await call("editMessage", `/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`, { verb: "PATCH", body: { content, ...noMentions, flags: noPreviews, components: componentsOf(editOptions.buttons ?? []) } });
    },
    answerInteraction: async (interaction, answer) => {
      // 6: acknowledge and leave the message as it is, to be edited next. 4: a new message, only the presser's.
      const body = answer.kind === "nothing" ? { type: 6 } : { type: 4, data: { content: answer.text, flags: onlyThePresser, ...noMentions } };
      await call("answerInteraction", `/interactions/${encodeURIComponent(interaction.id)}/${encodeURIComponent(interaction.token)}/callback`, { verb: "POST", body, authorized: false });
    },
    sendTyping: async (channelId) => {
      await call("sendTyping", `/channels/${encodeURIComponent(channelId)}/typing`, { verb: "POST" });
    },
    downloadAttachment: download,
    messagesAfter: async (channelId, messageId, limit) => {
      const found = await call<DiscordMessage[]>("messagesAfter", `/channels/${encodeURIComponent(channelId)}/messages?after=${encodeURIComponent(messageId)}&limit=${limit}`, { verb: "GET" });
      // Discord lists the newest first.
      return [...found].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));
    },
  };
}
