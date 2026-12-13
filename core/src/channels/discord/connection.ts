// Connecting a Discord bot and letting it go, as Settings does it (docs/decisions/0.3-features.md › 3), so the window and
// the tests share one way: the token is checked with Discord before anything is kept, kept in the key store the way
// Telegram's is (never in a settings file, a log or a message), and removed with everything the pairing held.

import type { SecretStore } from "../../safety/index.ts";
import { secretNames } from "../../running/settings.ts";
import type { Pairing } from "../pairing.ts";
import { discordApi, discordProblem, type DiscordUser } from "./api.ts";
import { discordState } from "./state.ts";

/**
 * Where the person adds their bot to a server of their own: the `bot` scope and no permissions, since hubnx Agent only
 * answers direct messages. Discord lets a person message a bot only when they share a server with it. The bot user's id
 * is its application's (the invitation's `client_id`).
 */
export function discordInviteLink(applicationId: string): string {
  return `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(applicationId)}&scope=bot&permissions=0`;
}

/**
 * A token from Discord's developer portal: checked, then kept, with a code to send the bot to pair. `beforeKeeping` runs
 * after Discord has answered and before anything is kept: the app refuses there if work began while it waited.
 */
export async function connectDiscord(options: { readonly token: string; readonly secrets: SecretStore; readonly dataFolder: string; readonly base?: string; readonly beforeKeeping?: () => void }): Promise<{ readonly bot: DiscordUser; readonly pairing: Pairing }> {
  // A paste often brings a line break or a space along.
  const token = options.token.trim();
  const bot = await discordApi(token, options.base ? { base: options.base } : {})
    .getMe()
    .catch((error: unknown) => {
      throw new Error(discordProblem(error));
    });
  options.beforeKeeping?.();
  await options.secrets.set(secretNames.discordToken, token);
  return { bot, pairing: await discordState(options.dataFolder).newPairing(new Date()) };
}

/** The bot let go: its token removed and its pairing forgotten; the bot itself stays the person's, in the developer portal. */
export async function disconnectDiscord(options: { readonly secrets: SecretStore; readonly dataFolder: string }): Promise<void> {
  await options.secrets.delete(secretNames.discordToken);
  await discordState(options.dataFolder).forget();
}
