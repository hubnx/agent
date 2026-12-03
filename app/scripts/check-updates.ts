/**
 * Step 6's update line as the person meets it (docs/decisions/v1-step6.md › 1), on the unpackaged app with a pretend
 * ready update (`SUREHAND_UPDATE_FOR_THIS_RUN`, a check-only setting) and the scripted model (port 1234): the line,
 * What's new folded under it, "Restart when done" while a card waits, and the restart once the card is answered (a
 * check run quits where a real update installs); then a security fix's line, with its quiet-hours restart and
 * "restart now"; Settings › About. Real downloads, installs and Go back are scripts/check-update.ts's, on packaged
 * copies. Hidden, never taking the screen (app-run.ts). Result in surehand/local/updates-check/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-updates.ts
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";
import { appVersion } from "./start.ts";

const out = path.join(local, "updates-check");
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
const model = await standInModel();

try {
  // An ordinary update: the line, What's new, Restart when done while a card waits, the restart once it's answered.
  {
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, { SUREHAND_UPDATE_FOR_THIS_RUN: JSON.stringify({ version: "0.2.0", security: false }) });
    const output: string[] = [];
    running.process().stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    try {
      const line = page.locator('[data-notice="update"]');
      await line.waitFor({ timeout: 30_000 });
      check((await line.innerText()).startsWith("hubnx Agent 0.2.0 is ready"), "a ready update is a quiet line at the top, not a dialog");
      check((await line.locator(".update-notes").isHidden()) && (await line.getByRole("button", { name: "Restart to update" }).count()) === 1, "What's new is folded, and the button restarts now while nothing runs");
      await line.getByRole("button", { name: "What's new" }).click();
      check((await line.locator(".update-notes li").count()) === 2, "What's new opens to the version's lines");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(out, "line-phone.png") });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.screenshot({ path: path.join(out, "line-desktop.png") });
      const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
      await box.fill("Remind me to water the plants every hour");
      await box.press("Enter");
      const card = page.locator('.card[data-waiting="true"]');
      await card.waitFor({ timeout: 60_000 });
      await line.getByRole("button", { name: "Restart when done" }).waitFor({ timeout: 10_000 });
      check(true, "while a card waits, the button reads Restart when done");
      await line.getByRole("button", { name: "Restart when done" }).click();
      await line.getByText("hubnx Agent restarts as soon as it finishes what it's doing.").waitFor({ timeout: 10_000 });
      check(running.process().exitCode === null, "pressed while a card waits, it doesn't restart over it");
      await page.screenshot({ path: path.join(out, "when-done.png") });
      await card.getByRole("button", { name: /^Don't/ }).click();
      await new Promise<void>((resolve) => (running.process().exitCode !== null ? resolve() : running.process().once("exit", () => resolve())));
      check(output.join("").includes("surehand_update_restart reason=asked"), "once the card is answered and nothing runs, it restarts into the update");
    } catch (error) {
      await page.screenshot({ path: path.join(out, "failed-ordinary.png") }).catch(() => undefined);
      throw error;
    } finally {
      await close();
    }
  }
  // A security fix, with quiet hours away from now: when it restarts by itself, or now; and Settings › About.
  const hourNow = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hour12: false }).format(new Date())) % 24;
  const withQuietHours = (from: number, until: number) => async (data: string) => {
    const file = path.join(data, "settings.json");
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), quietHours: { from, until } }));
  };
  const hourWords = (hour: number) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(2000, 0, 1, hour, 0));
  {
    const [from, until] = [(hourNow + 3) % 24, (hourNow + 5) % 24];
    const { page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, withQuietHours(from, until), { SUREHAND_UPDATE_FOR_THIS_RUN: JSON.stringify({ version: "0.2.1", security: true }) });
    try {
      const line = page.locator('[data-notice="update"]');
      await line.waitFor({ timeout: 30_000 });
      const words = await line.innerText();
      check(words.startsWith(`This update fixes a security problem. hubnx Agent restarts ${from >= 18 || from <= 4 ? "tonight" : new Date().getHours() < from ? "today" : "tomorrow"} between ${hourWords(from)} and ${hourWords(until)} when it isn't working, or restart now`), `a security fix says when it restarts by itself, in the quiet hours: "${words.split("\n")[0]}"`);
      check((await line.getByRole("button", { name: "restart now" }).count()) === 1, "and offers to restart now");
      await page.screenshot({ path: path.join(out, "security.png") });
      await page.locator("#open-settings").click();
      const about = page.locator("dialog#settings section").filter({ has: page.getByRole("heading", { name: "About" }) });
      await about.waitFor({ timeout: 10_000 });
      check((await about.innerText()).includes(`hubnx Agent ${appVersion}`), "Settings › About names the version");
      await about.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(out, "about.png") });
    } catch (error) {
      await page.screenshot({ path: path.join(out, "failed-security.png") }).catch(() => undefined);
      throw error;
    } finally {
      await close();
    }
  }
  // In quiet hours, with nothing running and no card waiting: it restarts by itself, once.
  {
    const { running, close } = await launchApp({ route: "lmstudio", model: "scripted" }, withQuietHours(hourNow, (hourNow + 2) % 24), { SUREHAND_UPDATE_FOR_THIS_RUN: JSON.stringify({ version: "0.2.1", security: true }) });
    const output: string[] = [];
    running.process().stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no restart within 30 seconds")), 30_000);
        const done = () => (clearTimeout(timer), resolve());
        if (running.process().exitCode !== null) done();
        else running.process().once("exit", done);
      });
      check(output.join("").includes("surehand_update_restart reason=security"), "in quiet hours, idle, a security fix restarts hubnx Agent by itself");
    } finally {
      await close();
    }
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
