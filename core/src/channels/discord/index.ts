// The Discord channel's public surface (docs/decisions/0.3-features.md › 3). Callers import from here and nowhere deeper.
export { discordApi, DiscordError, discordProblem, looksLikeDiscordToken, type DiscordApi, type DiscordAttachment, type DiscordUser } from "./api.ts";
export { discordChannel, discordChannelMaker, type DiscordChannel, type DiscordChannelOptions } from "./channel.ts";
export { connectDiscord, disconnectDiscord, discordInviteLink } from "./connection.ts";
export { discordState, type DiscordState, type Owner } from "./state.ts";
