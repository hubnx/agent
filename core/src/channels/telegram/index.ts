// The Telegram channel's public surface (docs/port/telegram.md). Callers import from here and nowhere deeper.
export { telegramApi, TelegramError, telegramProblem, type TelegramApi, type TelegramUpdate, type TelegramUser } from "./api.ts";
export { telegramChannel, telegramChannelMaker, type TelegramChannel, type TelegramChannelOptions } from "./channel.ts";
export { splitReply, toTelegramHtml } from "./format.ts";
export { telegramState, type Owner, type TelegramState } from "./state.ts";
