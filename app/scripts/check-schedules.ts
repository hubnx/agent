/**
 * Step 3b's proof for the Schedules sheet (docs/decisions/v1-step3.md › 3b), on the scripted model (stand-in-model.ts,
 * port 1234):
 * - A schedule set up through its card shows in the sheet, in the chat's own words.
 * - Pause, Resume, Run now and Delete (after its confirmation) are the person's own: none asks a card.
 * - Run now's result comes as a message in the conversation, and its row in the Log; Delete leaves the sheet empty,
 *   with an example to ask.
 * - Staying awake (v1-screens.md › Step 3): while a card waits macOS lists hubnx Agent as keeping the computer from
 *   idling into sleep, and not once the work is done; the switch "Keep this computer awake for schedules" holds it
 *   while on. Read from `pmset -g assertions`, which changes nothing.
 * Hidden, never taking the screen (app-run.ts). Result in surehand/local/schedules-check/result.txt (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-schedules.ts
 */
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "schedules-check");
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

/** Whether macOS lists this process as keeping the computer from idling into sleep: its own report, read only. */
const keptAwakeBy = (pid: number) =>
  execFileSync("pmset", ["-g", "assertions"], { encoding: "utf8" })
    .split("\n")
    .some((line) => line.includes(`pid ${pid}(`) && /NoIdleSleepAssertion|PreventUserIdleSystemSleep/.test(line));
const settles = async (want: boolean, pid: number) => {
  for (let tries = 0; tries < 50 && keptAwakeBy(pid) !== want; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  return keptAwakeBy(pid) === want;
};

const model = await standInModel().catch(() => null);
if (!model) {
  note("FAILED: LM Studio's port (1234) is in use: close LM Studio, then run this again.");
  process.exit(1);
}
try {
  const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" });
  const pid = running.process().pid!;
  try {
    const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
    await box.fill("Remind me to water the plants every hour");
    await box.press("Enter");
    await page.locator('.card[data-waiting="true"]').waitFor({ timeout: 60_000 });
    // Awake while working (v1-screens.md › Step 3): a card waiting is work under way.
    check(await settles(true, pid), "while a card waits, macOS lists hubnx Agent as keeping the computer awake");
    await page.getByRole("button", { name: "Set it up", exact: true }).click();
    await page.locator('.card[data-outcome="done"]').waitFor({ timeout: 60_000 });
    await page.getByText("Set up: I'll remind you").waitFor({ timeout: 60_000 });
    check(await settles(false, pid), "once the work is done, it lets the computer sleep again");
    const cards = await page.locator(".card").count();

    const sheet = page.locator("dialog#schedules");
    const water = sheet.locator(".schedule").filter({ hasText: "Water" });
    const status = water.locator(".schedule-status");
    const result = water.locator(".schedule-result");
    await page.getByRole("button", { name: "Schedules" }).click();
    await water.waitFor({ timeout: 10_000 });
    const what = await water.locator(".schedule-what").innerText();
    check(/every hour/i.test(what) && /tell you “Water the plants”/.test(what) && /^Next: /.test(await status.innerText()), `the schedule shows in the sheet: “${what}” · ${await status.innerText()}`);

    await water.getByRole("button", { name: "Pause" }).click();
    await water.getByRole("button", { name: "Resume" }).waitFor({ timeout: 10_000 });
    check((await status.innerText()) === "Paused by you." && (await result.innerText()).startsWith("Paused Water") && (await water.getByRole("button", { name: "Run now" }).count()) === 0, "Pause: paused by you, and Run now isn't offered while it's paused");

    await water.getByRole("button", { name: "Resume" }).click();
    await water.getByRole("button", { name: "Pause" }).waitFor({ timeout: 10_000 });
    check((await result.innerText()).startsWith("Resumed Water") && /^Next: /.test(await status.innerText()), `Resume: ${await result.innerText()}`);

    await water.getByRole("button", { name: "Run now" }).click();
    await result.getByText("Running Water now").waitFor({ timeout: 10_000 });
    await sheet.getByRole("button", { name: "Done", exact: true }).click();
    const told = await page.locator(".thread").getByText("Water the plants", { exact: true }).waitFor({ timeout: 30_000 }).then(() => true, () => false);
    check(told, "Run now: its message comes in the conversation");
    // A reminder's run doesn't use the AI, so its Log row comes from the schedule's own record (3a's gap).
    await page.getByRole("button", { name: "Log" }).click();
    const reminded = await page.locator("dialog#log .log-row").filter({ hasText: "Your schedule “Water” told you: “Water the plants”" }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
    check(reminded, "the Log has the reminder's run: Your schedule “Water” told you: “Water the plants”");
    await page.locator("dialog#log").getByRole("button", { name: "Done", exact: true }).click();

    await page.getByRole("button", { name: "Schedules" }).click();
    await water.getByRole("button", { name: "Delete" }).click();
    const asked = await water.locator(".schedule-confirm").innerText();
    await page.screenshot({ path: path.join(out, "delete-confirm.png") });
    await water.getByRole("button", { name: "Delete" }).click();
    await sheet.getByText("No schedules yet.").waitFor({ timeout: 10_000 });
    check(asked.startsWith("Delete “Water”?") && /record stays/.test(asked), `Delete asks in place first (“${asked}”), then the sheet is empty with an example to ask`);
    check((await page.locator(".card").count()) === cards, "none of the sheet's actions asked a card");
    await sheet.getByRole("button", { name: "Done", exact: true }).click();

    // "Keep this computer awake for schedules": held while it's on, let go when it's off.
    await page.getByRole("button", { name: "Settings" }).click();
    const keepAwake = page.getByRole("switch", { name: "Keep this computer awake for schedules" });
    check(!(await keepAwake.isChecked()), "Keep this computer awake for schedules is off at first");
    await keepAwake.click();
    const held = await settles(true, pid);
    await keepAwake.click();
    check(held && (await settles(false, pid)), "its switch keeps the computer awake while on, and lets it sleep when off");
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
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
