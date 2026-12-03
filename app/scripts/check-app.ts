/**
 * v1 step 1's proof (docs/decisions/v1-app.md › Built in order): a turn on Ollama (free, on this Mac) through the
 * window, its card answered there, then Quit, leaving no process behind; and a measure of a local model (fix 4 of
 * 2b's review): whether it sets up the schedule from the person's own words, or only once the call is spelled out.
 * The model is the 8 GB tier's unless named. Starts Ollama if it isn't running, and stops what it started. Result
 * and a picture in surehand/local/app-check/<model>/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-app.ts [ollama model]
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { openSync } from "node:fs";
import path from "node:path";
import { dataFolder, launchApp, leftRunning, local } from "./app-run.ts";
import { localModelFor } from "@surehand/core/models";
import { appFolder } from "./start.ts";

const model = process.argv[2] ?? localModelFor(8 * 1024 ** 3).model;
// How long a turn may take: 4 minutes covers the 9B on a CPU (86 s to its card, 2026-11-17); the 27B does about three
// times the work per word, so a model of 20B or more gets 12.
const turnTimeout = Number(/(\d+)b\b/i.exec(model)?.[1] ?? 0) >= 20 ? 720_000 : 240_000;
const out = path.join(local, "app-check", model.replace(/[^a-z0-9.-]/gi, "-"));
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const lines: string[] = [];
const note = (line: string) => {
  console.log(line);
  lines.push(line);
};

const ollamaUp = () => fetch("http://127.0.0.1:11434/api/tags").then((response) => response.ok, () => false);
let ollama: ChildProcess | null = null;
if (!(await ollamaUp())) {
  const log = openSync(path.join(out, "ollama-serve.log"), "w");
  ollama = spawn("taskpolicy", ["-b", "ollama", "serve"], { stdio: ["ignore", log, log] });
  for (let tries = 0; !(await ollamaUp()); tries++) {
    if (tries > 60) throw new Error("Ollama didn't start in 30 s");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  note("Started Ollama for this check.");
}

/**
 * The core's process. A utilityProcess's command line never names its script (step 1's review, finding 10: the
 * check matched nothing, so it couldn't fail); it carries Electron's service name and this run's own Electron folder.
 */
const coreRunning = () => {
  try {
    return execFileSync("pgrep", ["-f", `node.mojom.NodeService.*--user-data-dir=${path.join(dataFolder, "app", "electron")}`], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

let failed = false;
try {
  const { page, close } = await launchApp({ route: "ollama", model });
  try {
    note(`Model: ${model}`);
    note(`Data folder: ${path.relative(path.resolve(appFolder, ".."), dataFolder)}`);
    // The check sees the core's process while it runs, so seeing none after Quit means something.
    await page.getByRole("heading", { name: "Ask hubnx Agent to do something" }).waitFor();
    if (coreRunning().length === 0) throw new Error("The core's process can't be found while it runs: the check after Quit would prove nothing");
    note("The core's process is found while it runs.");
    const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
    const card = page.locator('.card[data-waiting="true"]');
    const replies = page.locator(".message.surehand");
    // First the person's own words: the measure of the model. A small model may fumble the schedule tool's nested
    // input (2026-11-14: qwen2.5:3b sent the action as a bare word), so then the call is spelled out, twice at most:
    // the proof of the app's path, not the model's skill.
    const spelled = 'Use set_schedule with name "Water", timing {"kind": "every", "minutes": 60} and action {"kind": "tell", "text": "Drink some water"}.';
    const started = Date.now();
    for (const [index, ask] of ["Remind me every hour to drink some water.", `Please set that up. ${spelled}`, `Please call set_schedule now. ${spelled}`].entries()) {
      const before = await replies.count();
      note(`Person: ${ask}`);
      await box.fill(ask);
      await box.press("Enter");
      const seen = await Promise.race([
        card.waitFor({ timeout: turnTimeout }).then(() => "card" as const),
        replies.nth(before).waitFor({ timeout: turnTimeout }).then(() => "reply" as const),
      ]);
      if (seen === "card" || (await card.count()) > 0) {
        note(index === 0 ? `MEASURE: set up from the person's own words, the card in ${Math.round((Date.now() - started) / 1000)} s` : `MEASURE: needed the call spelled out (ask ${index + 1})`);
        break;
      }
      note(`hubnx Agent (no card): ${(await replies.nth(before).innerText()).slice(0, 300)}`);
    }
    await card.waitFor({ timeout: 5_000 });
    note(`Card: ${await card.locator(".card-summary").innerText()}`);
    const repliesBefore = await replies.count();
    const yes = card.locator(".card-actions button.card-yes");
    note(`Pressed: ${await yes.innerText()}`);
    await yes.click();
    // Settled in place with what came of it, from the log: "Set up · 9:16 AM".
    await page.locator('.card[data-outcome="done"] .card-ended').first().waitFor({ timeout: 60_000 });
    note(`Card settled: ${await page.locator(".card-ended").first().innerText()}`);
    await replies.nth(repliesBefore).waitFor({ timeout: turnTimeout });
    note(`hubnx Agent: ${(await replies.nth(repliesBefore).innerText()).slice(0, 500)}`);
    const receipt = replies.nth(repliesBefore).locator(".receipt");
    note((await receipt.count()) > 0 ? `Receipt: ${(await receipt.innerText()).replace(/\n+/g, " | ")}` : "Receipt: none (FAILED: the turn set up a schedule)");
    if ((await receipt.count()) === 0) throw new Error("No receipt under a reply whose turn acted");
    await page.locator("#working").waitFor({ state: "hidden", timeout: 60_000 });
    await page.screenshot({ path: path.join(out, "turn.png") });
  } finally {
    await close();
  }
  // Quit stops hubnx Agent in order; nothing of the app may be left.
  for (let tries = 0; tries < 50 && (leftRunning().length > 0 || coreRunning().length > 0); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  const left = [...leftRunning(), ...coreRunning()];
  note(left.length === 0 ? "After Quit: no app process left." : `After Quit, still running: ${left.join(", ")}`);
  failed = left.length > 0;
} catch (error) {
  failed = true;
  note(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (ollama) {
    const stopped = ollama;
    const exited = new Promise((resolve) => stopped.once("exit", resolve));
    stopped.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    note(stopped.exitCode !== null || stopped.signalCode !== null ? "Stopped the Ollama this check started." : "The Ollama this check started didn't stop within 10 s: stop it with `pkill -f 'ollama serve'`.");
  }
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
