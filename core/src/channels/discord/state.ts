// What the Discord channel keeps, in the data folder's `discord/` (docs/decisions/0.3-features.md › 3):
// - `owner.json`: the paired person's Discord id and the id of their direct-message chat with the bot (never a
//   username, which changes), and `pairing.json`: the one-time code waiting for them: both as Telegram's, by
//   channels/pairing.ts;
// - `last-message.json`: the newest of the person's messages that was answered, so a message sent while hubnx Agent was
//   off or disconnected (Discord doesn't send those again once a session can't be resumed) is fetched from the chat and
//   answered, with its age said.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeWhole } from "../../storage/index.ts";
import { pairedPerson, typedCode } from "../pairing.ts";

/**
 * Ids are Discord's: numbers too big for JavaScript's, kept as the strings they come as. `userName` is only for Settings
 * to say who the bot is paired with, as it was when they paired; who is answered is decided by `userId` alone.
 */
export type Owner = { readonly userId: string; readonly channelId: string; readonly pairedAt: string; readonly botName: string; readonly userName: string };

/** Message ids grow with time: the larger is the newer. */
export const newerMessage = (a: string, b: string): boolean => BigInt(a) > BigInt(b);

export function discordState(dataFolder: string) {
  const folder = join(dataFolder, "discord");
  const person = pairedPerson<Owner>(folder);
  const lastMessageFile = join(folder, "last-message.json");
  async function lastMessageId(): Promise<string | null> {
    try {
      return (JSON.parse(await readFile(lastMessageFile, "utf8")) as string | null) ?? null;
    } catch {
      return null;
    }
  }
  // One mark at a time, each read after the last was written: two at once could leave the older one in the file.
  let marking: Promise<void> = Promise.resolve();
  return {
    owner: person.owner,
    setOwner: person.setOwner,
    /** Unpaired: the bot disconnected from hubnx Agent (the app's Settings), its pairing gone with it. */
    async forget(): Promise<void> {
      await person.forget();
      await writeWhole(lastMessageFile, JSON.stringify(null));
    },
    /** A new one-time code, replacing any earlier one: eight letters and digits, for the person to send to the bot. */
    newPairing: (now: Date) => person.newPairing(typedCode(), now),
    pairing: person.pairing,
    setPairing: person.setPairing,

    /** The newest message answered, or null before any. */
    lastMessageId,
    /** Moves the mark forward, never back: a message answered later than a newer one leaves it where it is. */
    markAnswered(messageId: string): Promise<void> {
      const marked = marking.then(async () => {
        const before = await lastMessageId();
        if (before === null || newerMessage(messageId, before)) await writeWhole(lastMessageFile, JSON.stringify(messageId));
      });
      marking = marked.catch(() => undefined);
      return marked;
    },
  };
}

export type DiscordState = ReturnType<typeof discordState>;
