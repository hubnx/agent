/**
 * Step 8's Send feedback and Send the log (docs/decisions/v1-step8.md › 2) on the unpackaged app and the scripted model
 * (port 1234), keys for the run only: Settings › Send the log shows the log exactly as it would go, with an address, a
 * key and a bot token seeded into it taken out; a message too short is refused in words; a real one is sent to Hub
 * Nexus's live feedback route as a dry run (a copy run from the repo sends nothing else: every check, nothing kept,
 * mailed or counted) and thanked; Send feedback opens with the log unticked and hidden. Pictures and the result in
 * surehand/local/feedback-check/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-feedback.ts
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "feedback-check");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const lines: string[] = [];
let failed = false;
const check = (passed: boolean, what: string) => {
  const line = `${passed ? "PASS" : "FAIL"}: ${what}`;
  console.log(line);
  lines.push(line);
  if (!passed) failed = true;
};

// What a log can hold that must never leave: an address, an AI key, a Telegram bot's token (decoys only).
const secrets = ["sam@example.com", "sk-proj-decoy1234567890abcdef", "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0"];
// And a sentence the person said, echoed in an error and on a line of its own: never in what's sent.
const said = "Remind me to water the plants every hour";
const model = await standInModel();
try {
  const { page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, async (data) => {
    await mkdir(path.join(data, "app", "logs"), { recursive: true });
    await writeFile(path.join(data, "app", "logs", "surehand.log"), `2026-12-03T10:00:00.000Z surehand_email_failed: ${secrets[0]} refused with ${secrets[1]}\n2026-12-03T10:00:01.000Z surehand_telegram_stopped: ${secrets[2]}\n2026-12-03T10:00:02.000Z surehand_turn_failed: the model answered "${said}" with 400\nYou: ${said}\n`);
  });
  try {
    await page.locator("#open-settings").click();
    const settings = page.locator("dialog#settings");
    await settings.getByRole("button", { name: "Send the log" }).click();
    const shown = settings.locator(".feedback-log");
    await shown.waitFor({ timeout: 10_000 });
    const text = await shown.innerText();
    check(secrets.every((secret) => !text.includes(secret)) && text.includes("surehand_email_failed: <email> refused with <key>") && text.includes("<key>"), "Send the log shows the log exactly as it would go, with addresses, keys and tokens taken out");
    check(!text.includes("water the plants") && text.includes("surehand_turn_failed:"), "never what the person said: the event stays, the sentence it echoed is gone, and a line that isn't hubnx Agent's own event is left out");
    check(/^hubnx Agent \d+\.\d+\.\d+ · /.test(text) && /crash reports kept on this computer/i.test(text), "it starts with the version, the system and the crash reports' dates, never the reports themselves");
    check(await settings.locator("#feedback-log").isChecked(), "Send the log opens with the log ticked");
    await page.screenshot({ path: path.join(out, "send-the-log.png") });
    await settings.getByRole("button", { name: "Send", exact: true }).click();
    await settings.getByText("Write a little more: a sentence at least.").waitFor({ timeout: 10_000 });
    check(true, "a message too short is refused in words, and nothing is sent");
    await settings.locator("#feedback-message").fill("The calendar wouldn't connect today, with Outlook's address.");
    await settings.getByRole("button", { name: "Send", exact: true }).click();
    await settings.getByText("Thank you. It's on its way.").waitFor({ timeout: 30_000 });
    check(true, "a real message is sent to Hub Nexus's live feedback route as a dry run, and thanked");
    await page.screenshot({ path: path.join(out, "sent.png") });
    await settings.getByRole("button", { name: "Back" }).first().click();
    await settings.getByRole("button", { name: "Send feedback" }).click();
    await settings.locator("#feedback-message").waitFor({ timeout: 10_000 });
    check(!(await settings.locator("#feedback-log").isChecked()) && !(await settings.locator(".feedback-log").isVisible()), "Send feedback opens with the log unticked and hidden");
    check(await settings.getByText("With your message: hubnx Agent's version, your computer's system and chip, its language, and light or dark mode.").isVisible(), "the sheet says what goes with every message, log or not (step 8's review, privacy)");
    await page.screenshot({ path: path.join(out, "send-feedback.png") });
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");
} catch (error) {
  failed = true;
  lines.push(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  console.log(lines.at(-1));
} finally {
  model.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
