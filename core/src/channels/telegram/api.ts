// Telegram's Bot API, over fetch, just what hubnx Agent uses (docs/port/telegram.md). The token is in every address
// (`/bot<token>/`), so no address or error text from here ever reaches a log or a person: errors carry the
// method's name and Telegram's code only (OpenClaw's GHSA-xwcj-hwhf-h378: the token leaked through file links).
// Telegram's own error code decides what happened, never its words (#94787: a wait of 401 seconds was read as
// "unauthorised").

import { bytesUpTo } from "../capped-body.ts";

export type TelegramUser = { readonly id: number; readonly is_bot?: boolean; readonly first_name?: string; readonly username?: string };
export type TelegramChat = { readonly id: number; readonly type: "private" | "group" | "supergroup" | "channel" };
/** One size of a photo: Telegram sends each photo as several, smallest first. */
export type TelegramPhotoSize = { readonly file_id: string; readonly width: number; readonly height: number; readonly file_size?: number };
export type TelegramMessage = {
  readonly message_id: number;
  readonly date: number;
  readonly chat: TelegramChat;
  readonly from?: TelegramUser;
  readonly text?: string;
  readonly caption?: string;
  readonly voice?: unknown;
  readonly audio?: unknown;
  /** A file sent as a document; its name and type are the sender's claim (docs/decisions/0.3-features.md › 1). */
  readonly document?: { readonly file_id: string; readonly file_name?: string; readonly mime_type?: string; readonly file_size?: number };
  readonly photo?: readonly TelegramPhotoSize[];
  /** Set on a forwarded message: whose words they are (docs/port/telegram.md: the person forwarding isn't their author). */
  readonly forward_origin?: { readonly type: string; readonly sender_user?: TelegramUser; readonly sender_user_name?: string; readonly chat?: { readonly title?: string }; readonly sender_chat?: { readonly title?: string } };
  /** Sent through an inline bot: that bot's words. */
  readonly via_bot?: TelegramUser;
  /** When an edited message was edited. */
  readonly edit_date?: number;
};
export type TelegramCallback = { readonly id: string; readonly from: TelegramUser; readonly message?: TelegramMessage; readonly data?: string };
export type TelegramUpdate = {
  readonly update_id: number;
  readonly message?: TelegramMessage;
  readonly edited_message?: TelegramMessage;
  readonly callback_query?: TelegramCallback;
  readonly my_chat_member?: { readonly chat: TelegramChat; readonly from: TelegramUser; readonly new_chat_member: { readonly status: string } };
};

/** A file Telegram holds for the bot, as `getFile` names it: where to fetch it, and its size when Telegram says. */
export type TelegramFile = { readonly path: string; readonly size: number | null };

export type InlineButton = { readonly text: string; readonly callback_data: string };

/** A failed call to Telegram in plain words, for the person: never a code, never the token. */
export function telegramProblem(error: unknown): string {
  if (!(error instanceof TelegramError)) return error instanceof Error ? error.message : "Telegram couldn't be used";
  switch (error.kind) {
    case "unauthorized":
      return "Telegram refused the bot's token: check it with @BotFather (it may have been revoked), then connect again";
    case "network":
      return "hubnx Agent couldn't reach Telegram: check the internet connection, then try again";
    case "rate_limited":
      return "Telegram asked hubnx Agent to wait a moment: try again shortly";
    case "conflict":
      return "Another program is using this bot (another hubnx Agent, or OpenClaw): close it first";
    case "server":
      return "Telegram is having trouble right now: try again in a few minutes";
    case "rejected":
      return "Telegram refused the request";
  }
}

/** A failed call: what kind, for deciding what to do; never the token, never Telegram's text as a reason. */
export class TelegramError extends Error {
  readonly method: string;
  readonly kind: "unauthorized" | "conflict" | "rate_limited" | "rejected" | "server" | "network";
  readonly retryAfterSeconds: number | null;

  constructor(method: string, kind: TelegramError["kind"], retryAfterSeconds: number | null = null) {
    super(`Telegram ${method}: ${kind}${retryAfterSeconds !== null ? ` (wait ${retryAfterSeconds} s)` : ""}`);
    this.name = "TelegramError";
    this.method = method;
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export type TelegramApi = {
  getMe(): Promise<TelegramUser>;
  /** The bot's name as people see it, and setting it (Bot API 6.7); its picture can be set only in BotFather. */
  getMyName(): Promise<string>;
  setMyName(name: string): Promise<void>;
  getUpdates(offset: number, timeoutSeconds: number, signal: AbortSignal): Promise<TelegramUpdate[]>;
  /** `silent`: delivered without a sound (Telegram's `disable_notification`). */
  sendMessage(chatId: number, text: string, options?: { readonly html?: boolean; readonly buttons?: readonly (readonly InlineButton[])[]; readonly silent?: boolean }): Promise<TelegramMessage>;
  /** An edited card loses its buttons, unless `buttons` gives the ones it keeps ("Ask me again", a yes once shown in full). */
  editMessage(chatId: number, messageId: number, text: string, options?: { readonly html?: boolean; readonly buttons?: readonly (readonly InlineButton[])[] }): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
  sendTyping(chatId: number): Promise<void>;
  leaveChat(chatId: number): Promise<void>;
  /** Where a file can be fetched (bots may fetch up to 20 MB; a larger one is refused here, as `rejected`). */
  getFile(fileId: string): Promise<TelegramFile>;
  /**
   * A file's bytes, cut off at `mostBytes` however large Telegram said it was. The address carries the bot's token, so it
   * is made here and nowhere else: a failure is a `TelegramError` (the method's name and the kind), never the address.
   */
  downloadFile(file: TelegramFile, mostBytes: number): Promise<Uint8Array>;
};

/** The updates hubnx Agent asks for: nothing else reaches it (docs/port/telegram.md › 3). */
export const askedUpdates = ["message", "edited_message", "callback_query", "my_chat_member"] as const;

export function telegramApi(token: string, options: { readonly base?: string; readonly fetch?: typeof fetch } = {}): TelegramApi {
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("That doesn't look like a Telegram bot token (it's two parts with a colon, from BotFather)");
  const base = options.base ?? "https://api.telegram.org";
  const send = options.fetch ?? fetch;

  async function call<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let response: Response;
    try {
      response = await send(`${base}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "error", ...(signal ? { signal } : {}) });
    } catch (error) {
      if ((error as Error).name === "AbortError") throw error;
      throw new TelegramError(method, "network");
    }
    let answer: { ok?: boolean; result?: T; error_code?: number; parameters?: { retry_after?: number } };
    try {
      answer = (await response.json()) as typeof answer;
    } catch {
      throw new TelegramError(method, response.status >= 500 ? "server" : "rejected");
    }
    if (answer.ok) return answer.result as T;
    const code = answer.error_code ?? response.status;
    if (code === 401 || code === 404) throw new TelegramError(method, "unauthorized");
    if (code === 409) throw new TelegramError(method, "conflict");
    if (code === 429) throw new TelegramError(method, "rate_limited", typeof answer.parameters?.retry_after === "number" ? answer.parameters.retry_after : 1);
    if (code >= 500) throw new TelegramError(method, "server");
    throw new TelegramError(method, "rejected");
  }

  async function getFile(fileId: string): Promise<TelegramFile> {
    const found = await call<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId });
    // No path: Telegram can't hand the file over (it is over 20 MB, say).
    if (typeof found.file_path !== "string" || found.file_path === "") throw new TelegramError("getFile", "rejected");
    return { path: found.file_path, size: typeof found.file_size === "number" ? found.file_size : null };
  }

  async function downloadFile(file: TelegramFile, mostBytes: number): Promise<Uint8Array> {
    const method = "downloadFile";
    const segments = file.path.split("/");
    // The path goes into an address that carries the token: only a plain relative path ("documents/file_3.pdf") may.
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) throw new TelegramError(method, "rejected");
    let response: Response;
    try {
      response = await send(`${base}/file/bot${token}/${segments.map(encodeURIComponent).join("/")}`, { method: "GET", redirect: "error" });
    } catch {
      // Whatever the fetch said may hold the address: only the kind is kept.
      throw new TelegramError(method, "network");
    }
    if (!response.ok) throw new TelegramError(method, response.status === 401 ? "unauthorized" : response.status === 429 ? "rate_limited" : response.status >= 500 ? "server" : "rejected");
    const bytes = await bytesUpTo(response, mostBytes);
    if (bytes === "too_big") throw new TelegramError(method, "rejected");
    if (bytes === "broken") throw new TelegramError(method, "network");
    return bytes;
  }

  // Link previews off on every message: a preview is a fetch of a link nobody approved, by Telegram's servers.
  const noPreview = { link_preview_options: { is_disabled: true } };

  return {
    getMe: () => call<TelegramUser>("getMe", {}),
    getMyName: async () => (await call<{ name: string }>("getMyName", {})).name,
    setMyName: async (name) => {
      await call("setMyName", { name });
    },
    getUpdates: (offset, timeoutSeconds, signal) => call<TelegramUpdate[]>("getUpdates", { offset, timeout: timeoutSeconds, allowed_updates: askedUpdates }, signal),
    sendMessage: (chatId, text, sendOptions = {}) =>
      call<TelegramMessage>("sendMessage", {
        chat_id: chatId,
        text,
        ...noPreview,
        ...(sendOptions.html ? { parse_mode: "HTML" } : {}),
        ...(sendOptions.buttons ? { reply_markup: { inline_keyboard: sendOptions.buttons } } : {}),
        ...(sendOptions.silent ? { disable_notification: true } : {}),
      }),
    editMessage: async (chatId, messageId, text, editOptions = {}) => {
      // With no reply_markup an edited card loses its buttons.
      await call("editMessageText", { chat_id: chatId, message_id: messageId, text, ...noPreview, ...(editOptions.html ? { parse_mode: "HTML" } : {}), ...(editOptions.buttons ? { reply_markup: { inline_keyboard: editOptions.buttons } } : {}) });
    },
    answerCallback: async (callbackId, text) => {
      await call("answerCallbackQuery", { callback_query_id: callbackId, ...(text ? { text } : {}) });
    },
    sendTyping: async (chatId) => {
      await call("sendChatAction", { chat_id: chatId, action: "typing" });
    },
    leaveChat: async (chatId) => {
      await call("leaveChat", { chat_id: chatId });
    },
    getFile,
    downloadFile,
  };
}
