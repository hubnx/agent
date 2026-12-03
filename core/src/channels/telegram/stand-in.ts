// A stand-in for Telegram's Bot API on this computer, for tests only: long polling, sending, editing, taps, and
// the failures Telegram really gives (a wait asked for, HTML refused, a second poller). Step 8's proof runs against
// it (docs/port/telegram.md), so tests need neither a real bot nor a person to tap.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { TelegramUpdate } from "./api.ts";

export type SentMessage = { readonly chatId: number; readonly messageId: number; readonly text: string; readonly html: boolean; readonly buttons: unknown; readonly linkPreviewOff: boolean; readonly silent: boolean };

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

  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => void answer());
    async function answer() {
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

  return {
    base,
    sent,
    calls,
    /** A private message from a person. */
    message: (fromId: number, text: string, extra: Record<string, unknown> = {}) => push({ message: { message_id: nextMessageId++, date: Math.floor(Date.now() / 1000), chat: { id: fromId, type: "private" }, from: user(fromId), text, ...extra } }),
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
