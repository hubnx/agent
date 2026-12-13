// A stand-in for Telegram's Bot API on this computer, for tests only: long polling, sending, editing, taps, and
// the failures Telegram really gives (a wait asked for, HTML refused, a second poller), and files: `getFile` and the
// file address (which carries the bot's token, as the real one does). Step 8's proof runs against it
// (docs/port/telegram.md), so tests need neither a real bot nor a person to tap.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { TelegramUpdate } from "./api.ts";

export type SentMessage = { readonly chatId: number; readonly messageId: number; readonly text: string; readonly html: boolean; readonly buttons: unknown; readonly linkPreviewOff: boolean; readonly silent: boolean };

/** Bots may fetch files up to this size; `getFile` refuses a larger one, as Telegram does. */
const botDownloadLimit = 20 * 1024 * 1024;

/** One size of a photo a person sends: its pixels, its bytes, and the size Telegram would say when that isn't the bytes' length. */
export type StandInPhotoSize = { readonly width: number; readonly height: number; readonly bytes: Uint8Array; readonly declaredSize?: number };

export async function standInBotApi(options: { readonly token: string; readonly botName?: string }) {
  const updates: TelegramUpdate[] = [];
  const sent: SentMessage[] = [];
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const waiters: (() => void)[] = [];
  let nextUpdateId = 1;
  let nextMessageId = 100;
  // The bot's name as people see it: BotFather's until setMyName changes it.
  let botShownName = "hubnx Agent";
  const failures: { method: string; code: number; retryAfter?: number; onlyHtml?: boolean }[] = [];
  const holds: { readonly method: string; readonly released: Promise<void> }[] = [];
  /** The files the stand-in holds, by the id a message names them with. */
  const files = new Map<string, { readonly path: string; readonly bytes: Uint8Array; readonly declaredSize: number }>();
  /** Every request for a file's bytes: its whole address (the token in it, as the real one has it) and the status it was answered with. */
  const downloads: { readonly address: string; readonly status: number }[] = [];
  const downloadFailures: number[] = [];
  let nextFileNumber = 1;

  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => void answer());
    function serveFile(token: string, path: string) {
      const found = [...files.values()].find((each) => each.path === path);
      const status = token !== options.token ? 401 : downloadFailures.length > 0 ? downloadFailures.shift()! : found ? 200 : 404;
      downloads.push({ address: request.url ?? "", status });
      if (status !== 200) {
        response.writeHead(status);
        return response.end();
      }
      // The bytes are sent as they are, whatever size was said: a download that is longer than `getFile` said is still cut off by the client.
      response.writeHead(200, { "content-type": "application/octet-stream", "content-length": found!.bytes.length });
      response.end(found!.bytes);
    }
    async function answer() {
      const file = /^\/file\/bot([^/]+)\/(.+)$/.exec(request.url ?? "");
      if (file) return serveFile(file[1]!, decodeURIComponent(file[2]!));
      const [, token, method] = /^\/bot([^/]+)\/(\w+)$/.exec(request.url ?? "") ?? [];
      const parsed = (body ? JSON.parse(body) : {}) as Record<string, unknown>;
      const reply = (status: number, value: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      if (token !== options.token) return reply(401, { ok: false, error_code: 401, description: "Unauthorized" });
      calls.push({ method: method!, body: parsed });
      const failure = failures.findIndex((each) => each.method === method && (!each.onlyHtml || parsed["parse_mode"] === "HTML"));
      if (failure !== -1) {
        const { code, retryAfter } = failures.splice(failure, 1)[0]!;
        return reply(code, { ok: false, error_code: code, description: code === 429 ? `Too Many Requests: retry after ${retryAfter}` : "Bad Request", ...(retryAfter ? { parameters: { retry_after: retryAfter } } : {}) });
      }
      switch (method) {
        case "getMe":
          return reply(200, { ok: true, result: { id: 9_000, is_bot: true, first_name: botShownName, username: options.botName ?? "test_surehand_bot" } });
        case "getMyName":
          return reply(200, { ok: true, result: { name: botShownName } });
        case "setMyName":
          botShownName = String(parsed["name"] ?? "");
          return reply(200, { ok: true, result: true });
        case "getFile": {
          const found = files.get(String(parsed["file_id"]));
          if (!found) return reply(400, { ok: false, error_code: 400, description: "Bad Request: invalid file_id" });
          if (found.bytes.length > botDownloadLimit) return reply(400, { ok: false, error_code: 400, description: "Bad Request: file is too big" });
          return reply(200, { ok: true, result: { file_id: String(parsed["file_id"]), file_unique_id: `unique-${found.path}`, file_size: found.declaredSize, file_path: found.path } });
        }
        case "getUpdates": {
          const offset = Number(parsed["offset"] ?? 0);
          const ready = () => updates.filter((update) => update.update_id >= offset);
          if (ready().length === 0) await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, Math.min(Number(parsed["timeout"] ?? 0), 2) * 1000);
            waiters.push(() => {
              clearTimeout(timer);
              resolve();
            });
          });
          return reply(200, { ok: true, result: ready() });
        }
        case "sendMessage": {
          const message = { chatId: Number(parsed["chat_id"]), messageId: nextMessageId++, text: String(parsed["text"]), html: parsed["parse_mode"] === "HTML", buttons: (parsed["reply_markup"] as { inline_keyboard?: unknown } | undefined)?.inline_keyboard ?? null, linkPreviewOff: (parsed["link_preview_options"] as { is_disabled?: boolean } | undefined)?.is_disabled === true, silent: parsed["disable_notification"] === true };
          sent.push(message);
          // Telegram has it, but its answer is held: the channel is still sending it.
          const hold = holds.findIndex((each) => each.method === method);
          if (hold !== -1) await holds.splice(hold, 1)[0]!.released;
          return reply(200, { ok: true, result: { message_id: message.messageId, date: Math.floor(Date.now() / 1000), chat: { id: message.chatId, type: "private" }, text: message.text } });
        }
        default:
          return reply(200, { ok: true, result: true });
      }
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const push = (update: Omit<TelegramUpdate, "update_id">) => {
    updates.push({ ...update, update_id: nextUpdateId++ } as TelegramUpdate);
    for (const wake of waiters.splice(0)) wake();
  };
  const user = (id: number) => ({ id, is_bot: false, first_name: `Person ${id}` });
  const sentMessage = (fromId: number, extra: Record<string, unknown>, as: "message" | "edited_message" = "message") =>
    push({ [as]: { message_id: nextMessageId++, date: Math.floor(Date.now() / 1000), chat: { id: fromId, type: "private" }, from: user(fromId), ...extra } } as Omit<TelegramUpdate, "update_id">);
  /** A file Telegram now holds for the bot: where it is served, the id a message names it with, and the size Telegram will say. */
  const hold = (folder: "photos" | "documents", ending: string, bytes: Uint8Array, declaredSize: number | undefined) => {
    const number = nextFileNumber++;
    const fileId = `file-id-${number}`;
    files.set(fileId, { path: `${folder}/file_${number}${ending}`, bytes, declaredSize: declaredSize ?? bytes.length });
    return { file_id: fileId, file_size: declaredSize ?? bytes.length };
  };

  return {
    base,
    sent,
    calls,
    /** A private message from a person. */
    message: (fromId: number, text: string, extra: Record<string, unknown> = {}) => push({ message: { message_id: nextMessageId++, date: Math.floor(Date.now() / 1000), chat: { id: fromId, type: "private" }, from: user(fromId), text, ...extra } }),
    /** A photo, as Telegram sends one: every size it was made in, smallest first, and a caption if the person wrote one. */
    photo: (fromId: number, sizes: readonly StandInPhotoSize[], extra: Record<string, unknown> = {}) =>
      sentMessage(fromId, { photo: sizes.map((size) => ({ ...hold("photos", ".jpg", size.bytes, size.declaredSize), width: size.width, height: size.height })), ...extra }),
    /** A file sent as a document: Telegram says its name, type and size. `declaredSize` is what is said when it isn't the bytes' length. */
    document: (fromId: number, file: { readonly name: string; readonly mediaType: string; readonly bytes: Uint8Array; readonly declaredSize?: number }, extra: Record<string, unknown> = {}) =>
      sentMessage(fromId, { document: { ...hold("documents", file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")) : "", file.bytes, file.declaredSize), file_name: file.name, mime_type: file.mediaType }, ...extra }),
    /** A message the person edited. */
    edit: (fromId: number, extra: Record<string, unknown>) => sentMessage(fromId, { edit_date: Math.floor(Date.now() / 1000), ...extra }, "edited_message"),
    /** Every request for a file's bytes, with the address it was made at. */
    downloads,
    /** The next request for a file's bytes is answered with this status. */
    failNextDownload: (status: number) => downloadFailures.push(status),
    /** A tap on a card's button. */
    tap: (fromId: number, chatId: number, messageId: number, data: string) => push({ callback_query: { id: `tap-${nextUpdateId}`, from: user(fromId), data, message: { message_id: messageId, date: 0, chat: { id: chatId, type: "private" } } } }),
    /** The bot added to a group. */
    addedToGroup: (byId: number, groupId: number) => push({ my_chat_member: { chat: { id: groupId, type: "group" }, from: user(byId), new_chat_member: { status: "member" } } }),
    /** The next call to `method` fails as Telegram would. */
    failNext: (method: string, code: number, extra: { retryAfter?: number; onlyHtml?: boolean } = {}) => failures.push({ method, code, ...extra }),
    /** The next `method` (a send) is received but answered only on `release()`, as a slow network would. */
    holdNext: (method: string) => {
      let release = () => {};
      holds.push({ method, released: new Promise<void>((resolve) => (release = resolve)) });
      return { release: () => release() };
    },
    async close() {
      for (const wake of waiters.splice(0)) wake();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
