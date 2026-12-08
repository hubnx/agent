/**
 * The window's own checks, on the scripted stand-in model (stand-in-model.ts), for step 1's fresh review
 * (v1-app.md › Step 1's review):
 * - finding 1: the core's process dies under the window; the window says so and disables the message box instead
 *   of losing what's typed; two quick presses of "Try again" start one core, not two; the window reconnects to it
 *   and the conversation goes on.
 * - 0.1.1: a reply shows as it's written, then the finished reply takes its place (draft.png, finished.png).
 * - 0.2: a card's values in bold, and "No, because…" passing the person's reason to the AI (no-because.png).
 * Result in surehand/local/window-check/result.txt (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-window.ts
 */
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataFolder, launchApp, leftRunning, local } from "./app-run.ts";
import { slowReply, standInModel } from "./stand-in-model.ts";

const out = path.join(local, "window-check");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const lines: string[] = [];
const note = (line: string) => {
  console.log(line);
  lines.push(line);
};
const check = (passed: boolean, what: string) => {
  note(`${passed ? "PASS" : "FAIL"}: ${what}`);
  if (!passed) failed = true;
};
let failed = false;

/** The core's processes: a utilityProcess carries Electron's service name and this run's Electron folder. */
const cores = () => {
  try {
    return execFileSync("pgrep", ["-f", `node.mojom.NodeService.*--user-data-dir=${path.join(dataFolder, "app", "electron")}`], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

const model = await standInModel();
try {
  const { page, close } = await launchApp({ route: "lmstudio", model: "scripted" });
  try {
    await page.getByRole("heading", { name: "Ask hubnx Agent to do something" }).waitFor();
    const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
    check(cores().length === 1, "one core's process runs");

    // Finding 1: the core dies under the window.
    for (const pid of cores()) process.kill(Number(pid), "SIGKILL");
    await page.getByRole("heading", { name: "hubnx Agent couldn't start" }).waitFor({ timeout: 10_000 });
    check(await box.isDisabled(), "the window says hubnx Agent stopped, and the message box can't take a message that would be lost");

    // Two quick presses of Try again: one core.
    const again = page.getByRole("button", { name: "Try again" });
    await again.click();
    await again.click({ timeout: 1_000 }).catch(() => undefined);
    await page.getByRole("heading", { name: "Ask hubnx Agent to do something" }).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1_000);
    check(cores().length === 1, `two presses of Try again leave one core (found ${cores().length})`);

    // The window talks to the new core.
    await box.fill("Hello again");
    await box.press("Enter");
    await page.locator(".message.surehand").filter({ hasText: "OK." }).waitFor({ timeout: 20_000 });
    check(true, "the window reconnected: a message to the new core was answered");

    // 0.1.1: the reply grows in the window as it's written, then the finished reply takes its place, once.
    await box.fill("Explain the receipts slowly");
    await box.press("Enter");
    const draft = page.locator(".message.surehand.draft");
    await draft.waitFor({ timeout: 20_000 });
    const partly = (await draft.innerText()).trim();
    await page.screenshot({ path: path.join(out, "draft.png") });
    check(partly.length > 0 && slowReply.startsWith(partly) && partly.length < slowReply.length, `the reply shows as it's written ("${partly}")`);
    const finished = page.locator(".message.surehand:not(.draft)").filter({ hasText: slowReply });
    await finished.waitFor({ timeout: 20_000 });
    await page.screenshot({ path: path.join(out, "finished.png") });
    check((await draft.count()) === 0 && (await finished.count()) === 1, "the finished reply takes the growing one's place, shown once");

    // A card's values in bold, and "No, because…": the reason reaches the AI with the no (roadmap › Now and next 6.3).
    await box.fill("Remind me to water the plants every hour");
    await box.press("Enter");
    const card = page.locator('.card[data-waiting="true"]');
    await card.waitFor({ timeout: 20_000 });
    const bold = await card.locator(".card-facts strong").allInnerTexts();
    check(bold.length > 0 && bold.every((value) => /\d{1,2}:\d{2}|“/.test(value)) && !bold.some((value) => value.includes("Remind me")), `the card's times are in bold, the person's own words not (${bold.join(", ")})`);
    check((await card.getByRole("button", { name: "Don't set it up" }).count()) === 1, "one no before the reason opens");
    await card.getByRole("button", { name: "No, because…" }).click();
    const reason = card.getByRole("textbox", { name: /Why not\?/ });
    await reason.fill("not every hour, every morning");
    check((await card.getByRole("button", { name: "Don't set it up" }).count()) === 1, "one no while the reason is open: the one beside it");
    await page.screenshot({ path: path.join(out, "no-because.png") });
    // Escape in the reason box closes it and answers nothing: not a plain no, and what was typed is still there (the cards review, 5).
    await reason.press("Escape");
    check((await reason.isHidden()) && (await page.locator('.card[data-waiting="true"]').count()) === 1, "Escape closed the reason box and left the card unanswered");
    await card.getByRole("button", { name: "No, because…" }).click();
    check((await reason.inputValue()) === "not every hour, every morning", "the reason typed before Escape is still in the box once it's opened again");
    await reason.press("Enter");
    await page.locator(".message.surehand").filter({ hasText: "Understood: not every hour, every morning." }).waitFor({ timeout: 20_000 });
    check((await page.locator('.card[data-outcome="said_no"]').count()) === 1, "the card settled as a no, and the AI read the reason given with it");
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && (leftRunning().length > 0 || cores().length > 0); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0 && cores().length === 0, "after Quit, no app or core process is left");
} catch (error) {
  failed = true;
  note(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  model.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
