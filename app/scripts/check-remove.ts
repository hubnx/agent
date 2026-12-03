/**
 * Step 6's "Delete all of hubnx Agent's data on this computer" as the person meets it (docs/decisions/v1-step6.md › 3), on
 * the unpackaged app and the run's own data and files folders (never this computer's key store, login items or
 * Ollama, which a check run leaves alone): Settings › About's button, the sheet listing what goes with sizes and the
 * files folder's "may hold your own files", the files folder unticked, Delete everything, the last step and Quit; then
 * the data folder gone once hubnx Agent has quit and the files folder kept. Hidden (app-run.ts). Result in
 * surehand/local/remove-check/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-remove.ts
 */
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "remove-check");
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
const exists = (place: string) => access(place).then(() => true, () => false);
const model = await standInModel();
const dataFolder = path.join(local, "app-data");
const toolsFolder = path.join(local, "app-tools");

try {
  const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, async (data) => {
    await mkdir(path.join(data, "memory"), { recursive: true });
    await writeFile(path.join(data, "memory", "MEMORY.md"), "Sam rides a blue bike.\n");
    // A connected mailbox, so the sheet names its app password among what stays outside.
    const file = path.join(data, "settings.json");
    const settings = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...settings, email: { provider: "gmail", address: "sam@gmail.com", imap: { host: "imap.gmail.com", port: 993, secure: true }, smtp: { host: "smtp.gmail.com", port: 465, secure: true }, imapUser: "sam@gmail.com" } }));
  });
  try {
    await mkdir(toolsFolder, { recursive: true });
    await writeFile(path.join(toolsFolder, "my-notes.txt"), "My own notes.\n");
    await page.locator("#open-settings").click();
    const settings = page.locator("dialog#settings");
    await settings.getByRole("button", { name: "Delete all of hubnx Agent's data on this computer" }).click();
    await settings.getByRole("heading", { name: "Delete all of hubnx Agent's data on this computer?" }).waitFor({ timeout: 10_000 });
    const sheet = await settings.innerText();
    check(/Always deleted:\s+Your conversations, memory and settings/.test(sheet) && sheet.includes("Its keys, and Open at login") && (await settings.locator("#remove-data").count()) === 0, "what always goes is plain lines, never ticks that can't be changed");
    check(sheet.includes("You choose:") && (await settings.locator("#remove-files").isChecked()) && sheet.includes("May hold your own files: untick it to keep them."), "the files folder is a real choice, ticked, saying it may hold the person's own files");
    check(/Your files folder, (~|\/)/.test(sheet) && !sheet.includes("Your files folder, /Users/"), "the files folder's path is written with ~ for the home folder");
    check(sheet.includes("Your Gmail app password: revoke it on Gmail's page."), "a connected mailbox's app password is named among what stays outside");
    check((await settings.getByRole("button", { name: "Delete everything" }).count()) === 1, "with every choice ticked, the button says Delete everything");
    await page.screenshot({ path: path.join(out, "sheet.png") });
    await settings.locator("#remove-files").uncheck();
    const button = settings.getByRole("button", { name: /^Delete/ }).first();
    check(/^Delete( \d+ MB)?$/.test((await button.innerText()).trim()), `with the files folder unticked, the button says what it deletes: "${(await button.innerText()).trim()}"`);
    await button.click();
    await settings.getByRole("button", { name: "Quit hubnx Agent" }).waitFor({ timeout: 30_000 });
    check((await settings.innerText()).includes("Done. hubnx Agent deletes its folders as it quits."), "after: done as hubnx Agent quits, with the last step");
    await page.screenshot({ path: path.join(out, "done.png") });
    await settings.getByRole("button", { name: "Quit hubnx Agent" }).click();
    await new Promise<void>((resolve) => (running.process().exitCode !== null ? resolve() : running.process().once("exit", () => resolve())));
    let gone = false;
    for (let tries = 0; tries < 100 && !gone; tries++) {
      gone = !(await exists(dataFolder));
      if (!gone) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    check(gone, "once hubnx Agent has quit, its data folder is gone");
    check(await exists(path.join(toolsFolder, "my-notes.txt")), "and the unticked files folder is kept, the person's own notes in it");
  } catch (error) {
    await page.screenshot({ path: path.join(out, "failed.png") }).catch(() => undefined);
    throw error;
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
