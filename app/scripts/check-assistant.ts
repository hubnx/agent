/**
 * Step 3b's proof for Settings › Your assistant (docs/decisions/v1-step3.md › 3b), on the scripted model
 * (stand-in-model.ts, port 1234) and a stand-in Bot API, keys for this run only:
 * - A name, a drawn picture and a way of talking chosen in Settings: the replies carry the picture named for a screen
 *   reader, the message box and the fresh-start line take the name, SOUL.md carries the name and the way of talking.
 * - Cards keep their fixed words, never the name; Settings' headings stay "hubnx Agent"'s.
 * - The person's own picture is made square and small and kept in the data folder (a file given to this run instead of
 *   the system's dialog); Telegram's bot takes the name; the picture saved for BotFather (into a folder given to this run).
 * - A way of talking the person edited by hand in SOUL.md is asked about before it's replaced, and kept on "Keep mine".
 * Hidden, never taking the screen (app-run.ts). Result in surehand/local/assistant-check/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-assistant.ts
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { standInBotApi } from "@surehand/core/testing/telegram";
import { dataFolder, launchApp, leftRunning, local } from "./app-run.ts";
import { appFolder } from "./start.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "assistant-check");
const saveTo = path.join(out, "saved");
await rm(out, { recursive: true, force: true });
await mkdir(saveTo, { recursive: true });
// The person's own picture as an iPhone keeps a photo, HEIC, made from the app's icon by macOS's own sips (step 3's
// review, app 4: Electron alone reads only PNG and JPEG).
const heic = path.join(out, "photo.heic");
execFileSync("sips", ["-s", "format", "heic", path.join(appFolder, "brand", "icon-512.png"), "--out", heic], { stdio: "ignore" });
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
const soul = () => readFile(path.join(dataFolder, "memory", "SOUL.md"), "utf8").catch(() => "");
/** A PNG's width and height, from its header. */
const pngSize = async (file: string) => {
  const bytes = await readFile(file);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

const token = "123456789:AAstand-in-token-for-the-check-only-0";
const telegram = await standInBotApi({ token, botName: "my_surehand_bot" });
const model = await standInModel().catch(() => null);
if (!model) {
  note("FAILED: LM Studio's port (1234) is in use: close LM Studio, then run this again.");
  await telegram.close();
  process.exit(1);
}
try {
  const { page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, {
    SUREHAND_TELEGRAM_BASE: telegram.base,
    SUREHAND_KEYS_FOR_THIS_RUN: "1",
    SUREHAND_PICTURE_FOR_THIS_RUN: heic,
    SUREHAND_SAVE_TO_FOR_THIS_RUN: saveTo,
  });
  try {
    const box = page.getByRole("textbox", { name: /^Message / });
    await box.fill("What can you do?");
    await box.press("Enter");
    const picture = page.locator(".message.surehand img.assistant-picture").last();
    await picture.waitFor({ timeout: 60_000 });
    check((await picture.getAttribute("alt")) === "hubnx Agent", "a reply carries the assistant's picture, named hubnx Agent at first");

    // Telegram connected first, so its bot is there to take the name.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Connect Telegram" }).click();
    await page.locator("#telegram-token").fill(token);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.locator("img.qr").waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Back to Settings" }).first().click();

    // A name, a drawn picture, a way of talking.
    const name = page.locator("#assistant-name");
    await name.waitFor({ timeout: 10_000 });
    check((await page.getByRole("heading", { name: "Settings" }).count()) === 1 && (await page.getByRole("heading", { name: "Your assistant" }).count()) === 1, "Settings has a Your assistant section, its headings the app's own");
    await name.fill("Jarvis");
    await name.press("Tab");
    await page.getByText("Saved").first().waitFor({ timeout: 10_000 });
    await page.getByRole("radio", { name: "Sun" }).click();
    await page.getByRole("radio", { name: "Warm" }).click();
    for (let tries = 0; tries < 50 && !(await soul()).includes("Be warm and friendly"); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
    const written = await soul();
    check(written.includes("Your name is Jarvis.") && written.includes("Be warm and friendly"), "SOUL.md carries the name and the way of talking");
    check((await page.getByRole("radio", { name: "Sun" }).getAttribute("aria-checked")) === "true", "the Sun picture is the chosen one");
    for (let tries = 0; tries < 50 && !telegram.calls.some((call) => call.method === "setMyName"); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
    check(telegram.calls.find((call) => call.method === "setMyName")?.body["name"] === "Jarvis", "Telegram's bot takes the name Jarvis");

    // The bot's picture, for BotFather.
    await page.getByRole("button", { name: "Save the picture…" }).click();
    for (let tries = 0; tries < 50 && !(await stat(path.join(saveTo, "Jarvis.png")).then(() => true, () => false)); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
    const savedSize = await pngSize(path.join(saveTo, "Jarvis.png")).catch(() => null);
    check(savedSize?.width === 512 && savedSize.height === 512, "the picture is saved for BotFather, 512 px square");

    // A hand edit of the way of talking: asked about before it's replaced, kept on "Keep mine".
    const edited = (await soul()).replace("Be warm and friendly", "Be warm, friendly and a little cheeky");
    await writeFile(path.join(dataFolder, "memory", "SOUL.md"), edited);
    await page.getByRole("radio", { name: "Plain and brief" }).click();
    const asked = await page.getByText("Replace your edit with “Plain and brief”?").waitFor({ timeout: 10_000 }).then(() => true, () => false);
    await page.getByRole("button", { name: "Keep mine" }).click();
    check(asked && (await soul()) === edited, "a hand-edited way of talking is asked about first, and kept on Keep mine");

    // The person's own picture.
    await page.getByRole("button", { name: "Use my own picture…" }).click();
    await page.getByRole("radio", { name: "Your picture" }).waitFor({ timeout: 10_000 });
    const kept = await pngSize(path.join(dataFolder, "assistant", "picture.png")).catch(() => null);
    check(kept?.width === 256 && kept.height === 256 && (await page.getByRole("radio", { name: "Your picture" }).getAttribute("aria-checked")) === "true", "their own picture, a HEIC photo, is made 256 px square, kept in the data folder, and chosen");
    await page.screenshot({ path: path.join(out, "settings.png") });
    await page.locator("dialog#settings").getByRole("button", { name: "Done", exact: true }).click();

    // The conversation in its voice; a card in the app's fixed words.
    check((await picture.getAttribute("alt")) === "Jarvis" && (await picture.getAttribute("src"))?.startsWith("data:image/png") === true, "the reply's picture is now theirs, named Jarvis");
    check((await page.getByRole("textbox", { name: "Message Jarvis" }).count()) === 1, "the message box says Message Jarvis");
    await box.fill("/new");
    await box.press("Enter");
    const divider = page.locator(".fresh-start").last();
    await divider.waitFor({ timeout: 30_000 });
    check((await divider.innerText()).includes("Jarvis still remembers you"), `the fresh-start line takes the name: “${await divider.innerText()}”`);
    await box.fill("Remind me to water the plants every hour");
    await box.press("Enter");
    const card = page.locator('.card[data-waiting="true"]');
    await card.waitFor({ timeout: 60_000 });
    check(!(await card.innerText()).includes("Jarvis"), "a card keeps its fixed words, with no name in them");
    await page.screenshot({ path: path.join(out, "conversation.png") });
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
