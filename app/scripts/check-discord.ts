/**
 * 0.3 item 3's proof through the window (docs/decisions/0.3-features.md › 3, part 3b): Discord in the app, against a
 * stand-in for Discord on this computer (core's `standInDiscord`: its REST API, its Gateway and its file servers, never
 * Discord) and the scripted model (stand-in-model.ts, port 1234), keys kept for this run only.
 * - Settings › Discord › Connect: a mistyped token and a refused one are said plainly; the token is checked with Discord
 *   and kept; the invitation to a server and the pairing code are shown.
 * - The person sends the code to the bot: the screen says who it's paired with.
 * - A message on Discord raises a card in the window and on Discord; a press on Discord's Yes settles both, saying where.
 * - A stranger's message is ignored and a stranger's press settles nothing.
 * - A picture sent in the direct message reaches the model, and is kept in the files folder; a voice message is refused.
 * - Disconnect removes the token and the pairing, and the bot's connection closes; the token and the files' signed
 *   address are in no file the app wrote.
 * Hidden, never taking the screen (app-run.ts). Screenshots of Settings › Discord at every size, light and dark, and the
 * result, in surehand/local/discord-check/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-discord.ts
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { fakeDiscordToken, standInDiscord } from "@surehand/core/testing/discord";
import { dataFolder, launchApp, leftRunning, local, shootEverySize, toolsFolder } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "discord-check");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const lines: string[] = [];
let failed = false;
const note = (line: string) => {
  console.log(line);
  lines.push(line);
};
const check = (passed: boolean, what: string) => {
  note(`${passed ? "PASS" : "FAIL"}: ${what}`);
  if (!passed) failed = true;
};
const until = async (condition: () => boolean | Promise<boolean>, what: string, ms = 30_000) => {
  for (const giveUp = Date.now() + ms; Date.now() < giveUp; ) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${what}`);
};
/** Every regular file under a folder, as text where it is text: what the app wrote, for finding what it must never hold. */
async function everythingWritten(folder: string): Promise<string> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (entry.isFile()) found.push(await readFile(path.join(entry.parentPath, entry.name), "latin1").catch(() => ""));
  }
  return found.join("\n");
}

const token = fakeDiscordToken("in-token-for-the-check-only-0123456", "Gstand");
const person = "4242424242424242";
const stranger = "6666666666666666";
// A 1×1 PNG: what a picture sent in a direct message is, as far as the stand-in model cares.
const picture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const discord = await standInDiscord({ token, botName: "my-agent" });
const model = await standInModel().catch(() => null);
// The stand-in answers as an AI that sees pictures, saying back each part it was given (stand-in-model.ts › partsReceived).
if (model) model.seesPictures = true;
if (!model) {
  note("FAILED: LM Studio's port (1234) is in use: close LM Studio, then run this again.");
  await discord.close();
  process.exit(1);
}
try {
  const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, { SUREHAND_DISCORD_BASE: discord.base, SUREHAND_KEYS_FOR_THIS_RUN: "1" });
  const shoot = (screen: string, afterResize?: () => Promise<void>) => shootEverySize(running, page, out, screen, { afterResize });
  const discordSection = async () => void (await page.getByRole("heading", { name: "Discord", exact: true }).scrollIntoViewIfNeeded());
  const status = (from: Page) => from.evaluate(() => (window as unknown as { surehand: { request(request: object): Promise<Record<string, unknown>> } }).surehand.request({ method: "discord_status" }));
  try {
    await page.getByRole("heading", { name: "Ask hubnx Agent to do something" }).waitFor();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Connect Discord" }).waitFor();
    await discordSection();
    await shoot("1-settings-connect", discordSection);
    await page.getByRole("button", { name: "Connect Discord" }).click();
    await page.locator("#discord-token").waitFor();
    await shoot("2-steps");

    // A slip while pasting, then a token Discord doesn't know.
    await page.locator("#discord-token").fill("not a token");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    check(await page.getByText("That doesn't look like a Discord bot token").waitFor({ timeout: 10_000 }).then(() => true, () => false), "a mistyped token is refused, said plainly, before Discord is asked");
    check(discord.requests.length === 0, "nothing was sent to Discord for it");
    await page.locator("#discord-token").fill(token.replace("Gstand", "Gwrong"));
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    check(await page.getByText("Discord refused the bot's token").waitFor({ timeout: 10_000 }).then(() => true, () => false), "a token Discord refuses is said plainly, and nothing is kept");
    check((await status(page))["kind"] === "not_connected", "a refused token is not kept");

    await page.locator("#discord-token").fill(token);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const code = page.locator(".pairing-code");
    await code.waitFor({ timeout: 30_000 });
    check(discord.requests.some((request) => request.address === "/api/v10/users/@me" && request.authorization === `Bot ${token}`), "the token is checked with Discord before it's kept");
    const pairingCode = (await code.innerText()).trim();
    check(/^[A-HJ-NP-Z2-9]{8}$/.test(pairingCode), `the pairing code to send the bot is shown: ${pairingCode.slice(0, 2)}……`);
    const connected = await status(page);
    check(connected["invite"] === `https://discord.com/oauth2/authorize?client_id=${discord.botId}&scope=bot&permissions=0`, "the invitation adds the bot to a server with the bot scope and no permissions");
    check(await page.getByRole("button", { name: /Add the bot to a server/ }).isVisible(), "the screen offers to add the bot to a server of the person's own");
    await until(() => discord.open() === 1, "the bot connected to Discord's Gateway");
    check(discord.identifies.length >= 1 && discord.identifies.every((each) => each.intents === 1 << 12), "the bot asks Discord only for direct messages");
    await shoot("3-pairing");

    // The person sends the code to the bot.
    discord.message(person, pairingCode);
    await page.getByText("Paired with person-4242").waitFor({ timeout: 30_000 });
    check(true, "the screen says who the bot is paired with once the person sends the code");
    await shoot("4-paired");
    await page.getByRole("button", { name: "Back to Settings" }).first().click();
    await page.getByText("my-agent · paired with person-4242").waitFor();
    await discordSection();
    await shoot("5-settings-paired", discordSection);
    await page.getByRole("button", { name: "Done" }).click();

    // A message on Discord raises a card in the window and on Discord; a press on Discord's Yes settles both.
    discord.message(person, "Remind me to water the plants every hour");
    const windowCard = page.locator('.card[data-waiting="true"]');
    await windowCard.waitFor({ timeout: 60_000 });
    const cardOnDiscord = () => discord.sent.find((sent) => sent.buttons.length > 0);
    await until(() => cardOnDiscord() !== undefined, "the card on Discord");
    const card = cardOnDiscord()!;
    const yes = card.buttons[0]![0]!.customId;
    // A stranger's press on it settles nothing; the person's does.
    discord.press(stranger, discord.chatWith(stranger), card.messageId, yes);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    check((await windowCard.count()) === 1, "a stranger's press on the card settles nothing");
    discord.press(person, card.channelId, card.messageId, yes);
    await page.locator('.card[data-outcome="done"]').first().waitFor({ timeout: 60_000 });
    check(true, "a card raised on Discord shows in the window, and Discord's yes settles it there");
    const settled = await page.locator('.card[data-outcome="done"] .card-ended').first().innerText();
    // Discord's edits are paced a second apart, as Telegram's: waited for, not read at once.
    const lastEdit = () => discord.edits.at(-1)?.text ?? "";
    await until(() => /answered on Discord$/.test(lastEdit()), "Discord's copy settled").catch(() => undefined);
    check(settled.endsWith("answered on Discord") && /answered on Discord$/.test(lastEdit()), `both copies say where it was answered: “${settled}”`);
    check(discord.replies.every((reply) => reply.afterMs < 3_000) && discord.replies.length >= 2, "each press was answered within Discord's 3 seconds");
    await until(() => discord.sent.some((sent) => sent.channelId === discord.chatWith(person) && /Set up|remind you/i.test(sent.text)), "the reply on Discord");
    check(true, "the reply reaches Discord");

    // A stranger is ignored: no card, no reply, nothing sent to them.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const before = discord.sent.length;
    discord.message(stranger, "Remind me to water the garden every hour");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const cardsWaiting = await windowCard.count();
    check(cardsWaiting === 0 && discord.sent.length === before && !discord.sent.some((sent) => sent.channelId === discord.chatWith(stranger)), `a stranger's message is ignored: no card, no reply (${cardsWaiting} cards waiting, ${discord.sent.length - before} messages sent since)`);

    // A picture in the direct message reaches the model, and is kept in the files folder; a voice message is refused.
    discord.message(person, "What's on this plan?", { attachments: [discord.attachment("plan.png", picture, { mediaType: "image/png" })] });
    await page.getByText(/the picture “plan\.png”; a picture of type image\/png/).waitFor({ timeout: 60_000 });
    check(true, "a picture sent in the direct message reached the AI, with its name");
    await until(() => discord.sent.some((sent) => sent.text.includes("the picture “plan.png”")), "the answer about the picture on Discord");
    const fromChats = path.join(toolsFolder, "From chats");
    const days = await readdir(fromChats).catch(() => [] as string[]);
    const kept = days.length === 1 ? await readFile(path.join(fromChats, days[0]!, "plan.png")).catch(() => null) : null;
    check(kept !== null && kept.equals(picture), "the picture is kept in the files folder under From chats, as it was sent");
    check(discord.requests.filter((request) => request.address.startsWith("/attachments/")).every((request) => request.authorization === null), "the file was fetched without the bot's token");
    discord.message(person, "", { flags: 1 << 13, attachments: [discord.attachment("voice-message.ogg", Buffer.from("OggS"), { mediaType: "audio/ogg" })] });
    await until(() => discord.sent.some((sent) => sent.text.includes("voice notes or audio")), "the voice message's refusal on Discord");
    check(discord.requests.filter((request) => request.address.startsWith("/attachments/")).length === 1, "a voice message is refused with the shared line and never downloaded");

    // Disconnect lets the bot go: the token and the pairing are removed, and the connection closes.
    await page.getByRole("button", { name: "Settings" }).click();
    await discordSection();
    await page.getByRole("button", { name: "Disconnect" }).last().click();
    await page.getByRole("button", { name: "Connect Discord" }).waitFor({ timeout: 30_000 });
    check((await status(page))["kind"] === "not_connected", "Disconnect removes the token: Settings offers to connect again");
    check((await readFile(path.join(dataFolder, "discord", "owner.json"), "utf8").catch(() => "missing")).trim() === "null", "the pairing is forgotten");
    await until(() => discord.open() === 0, "the bot's connection to close");
    check(true, "the bot's connection to Discord is closed");
    const written = await everythingWritten(dataFolder);
    check(!written.includes(token) && !written.includes("Gstand.in-token") && !written.includes(discord.signature), "neither the token nor a file's signed address is in anything the app wrote");
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");
} catch (error) {
  failed = true;
  note(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  model.close();
  await discord.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
