/**
 * Step 3a's proof (docs/decisions/v1-step3.md): Telegram in the app, against a stand-in Bot API on this computer
 * (core's `standInBotApi`) and the scripted model (stand-in-model.ts, port 1234), keys kept for this run only.
 * - Settings › Telegram › Connect: the token checked and kept, a QR code of the pairing link shown.
 * - The person presses Start in Telegram (the link's code sent to the bot): the screen says it's paired.
 * - A message on Telegram raises a card in the window and on Telegram; a tap on Telegram's yes settles both.
 * - Disconnect lets the bot go.
 * Hidden, never taking the screen (app-run.ts). Result in surehand/local/telegram-check/result.txt (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-telegram.ts
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { standInBotApi } from "@surehand/core/testing/telegram";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "telegram-check");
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

const token = "123456789:AAstand-in-token-for-the-check-only-0";
const person = 4242;
const telegram = await standInBotApi({ token, botName: "my_surehand_bot" });
const model = await standInModel().catch(() => null);
if (!model) {
  note("FAILED: LM Studio's port (1234) is in use: close LM Studio, then run this again.");
  await telegram.close();
  process.exit(1);
}
try {
  const { page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, { SUREHAND_TELEGRAM_BASE: telegram.base, SUREHAND_KEYS_FOR_THIS_RUN: "1" });
  try {
    await page.getByRole("heading", { name: "Ask hubnx Agent to do something" }).waitFor();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Connect Telegram" }).click();
    await page.locator("#telegram-token").fill("not a token");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    check(await page.getByText("That doesn't look like a bot token").waitFor({ timeout: 10_000 }).then(() => true, () => false), "a mistyped token is refused, said plainly");
    await page.locator("#telegram-token").fill(token);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const qr = page.locator("img.qr");
    await qr.waitFor({ timeout: 30_000 });
    check(telegram.calls.some((call) => call.method === "getMe"), "the token is checked with Telegram before it's kept");
    const link = (await page.locator(".telegram-link button").innerText()).replace(/\s*↗$/, "");
    check(/^https:\/\/t\.me\/my_surehand_bot\?start=[A-Za-z0-9_-]+$/.test(link), `a QR code of the one-use link: ${link.replace(/start=.*/, "start=…")}`);
    await page.screenshot({ path: path.join(out, "pairing.png") });

    // The person presses Start in Telegram: the link's code reaches the bot.
    telegram.message(person, `/start ${new URL(link).searchParams.get("start")}`);
    await page.getByText("Paired with @my_surehand_bot").waitFor({ timeout: 30_000 });
    check(true, "the screen says it's paired once the person presses Start");

    // A message on Telegram: its card in the window and on Telegram; Telegram's yes settles both.
    await page.getByRole("button", { name: "Back to Settings" }).first().click();
    await page.getByRole("button", { name: "Done" }).click();
    telegram.message(person, "Remind me to water the plants every hour");
    const windowCard = page.locator('.card[data-waiting="true"]');
    await windowCard.waitFor({ timeout: 60_000 });
    await until(() => telegram.sent.some((sent) => JSON.stringify(sent.buttons ?? "").includes("a1:")), "the card on Telegram");
    const card = telegram.sent.find((sent) => JSON.stringify(sent.buttons ?? "").includes("a1:"))!;
    const yes = (card.buttons as { callback_data: string }[][])[0]![0]!.callback_data;
    telegram.tap(person, card.chatId, card.messageId, yes);
    await page.locator('.card[data-outcome="done"]').first().waitFor({ timeout: 60_000 });
    check(true, "a card raised on Telegram shows in the window, and Telegram's yes settles it there");
    // Both copies say where it was answered (3a's review: a trust signal when someone else could answer).
    const settled = await page.locator('.card[data-outcome="done"] .card-ended').first().innerText();
    // Telegram's edits are paced a second apart (step 3's review, telegram 6): waited for, not read at once.
    const lastEdit = () => telegram.calls.filter((call) => call.method === "editMessageText").map((call) => String(call.body["text"])).at(-1) ?? "";
    await until(() => /answered on Telegram$/.test(lastEdit()), "Telegram's copy settled").catch(() => undefined);
    check(settled.endsWith("answered on Telegram") && lastEdit().endsWith("answered on Telegram"), `both copies say where it was answered: “${settled}”`);
    await until(() => telegram.sent.some((sent) => sent.chatId === person && /Set up|remind you/i.test(sent.text)), "the reply on Telegram");
    check(true, "the reply reaches Telegram");

    // Disconnect lets the bot go.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("button", { name: "Connect Telegram" }).waitFor({ timeout: 30_000 });
    check(true, "Disconnect lets the bot go: Settings offers to connect again");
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
  await telegram.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
