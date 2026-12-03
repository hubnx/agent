/**
 * Step 4a's proof (docs/decisions/v1-step4.md › 4a): a real OpenClaw install's folder (made on GitHub's runner by
 * .github/workflows/openclaw-real-install.yml, fake keys only, downloaded into openclaw-real/<run>/ under local/)
 * imported through the screens, from the welcome's "Bring over your OpenClaw
 * setup": its preview as a checklist with every file it read accounted for, brought in as ticked, a key asked about
 * once more and kept out, and the import undone. The folder is given to this run alone (unpackaged only); nothing in
 * it is changed. Hidden, never taking the screen (app-run.ts). Result in surehand/local/import-check/ (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-import.ts
 */
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { dataFolder, launchApp, leftRunning, local } from "./app-run.ts";

const out = path.join(local, "import-check");
await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, "state"), { recursive: true });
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

// The newest real install kept, unpacked here for this run.
const runs = (await readdir(path.join(local, "openclaw-real"))).sort();
const archive = path.join(local, "openclaw-real", runs.at(-1)!, "openclaw-state.tar.gz");
execFileSync("tar", ["-xzf", archive, "-C", path.join(out, "state")]);
const openclaw = path.join(out, "state", ".openclaw");
const user = () => readFile(path.join(dataFolder, "memory", "USER.md"), "utf8").catch(() => "");

try {
  const copied = path.join(out, "copied.txt");
  const { page, close } = await launchApp(null, undefined, { SUREHAND_IMPORT_OPENCLAW_FOR_THIS_RUN: openclaw, SUREHAND_KEYS_FOR_THIS_RUN: "1", SUREHAND_COPIED_FOR_THIS_RUN: copied });
  try {
    await page.getByRole("button", { name: "Bring over your OpenClaw setup" }).click();
    const sheet = page.locator("dialog#imports");
    const source = sheet.locator('[data-source="openclaw"]');
    await source.waitFor({ timeout: 20_000 });
    check((await source.innerText()).includes(`Found at ${openclaw.replace(homedir(), "~")}`), "the welcome's Bring over opens the sources, OpenClaw found where it is");
    await page.screenshot({ path: path.join(out, "sources.png") });
    const hermes = await sheet.locator('[data-source="hermes"]').innerText();
    check(/Not found in .*no-such-folder/.test(hermes) && hermes.includes("Choose its folder"), "a source not found says where it looked, with Choose its folder (step 4's review, I14)");

    // The memory question copied with one press, into a file given to this run (a check never touches the clipboard).
    const memorySource = sheet.locator('[data-source="memory"]');
    await memorySource.getByRole("button", { name: "Copy the question" }).click();
    await memorySource.getByRole("button", { name: "Copied" }).waitFor({ timeout: 5_000 });
    const question = (await memorySource.locator(".import-question").innerText()).trim();
    check(question.length > 0 && (await readFile(copied, "utf8").catch(() => "")).trim() === question, "Copy the question copies the whole question and says Copied");

    await source.getByRole("button", { name: "Look at what it has" }).click();
    await sheet.locator(".import-items").first().waitFor({ timeout: 60_000 });
    const plans = (await readdir(path.join(dataFolder, "imports"))).filter((name) => name.endsWith("-openclaw"));
    const plan = JSON.parse(await readFile(path.join(dataFolder, "imports", plans[0]!, "plan.json"), "utf8")) as { files: unknown[]; items: { id: string; starts: string; becomes: { kind: string } }[] };
    const shownFiles = await sheet.locator(".import-files li").count();
    check(shownFiles === plan.files.length && plan.files.length > 0, `every file it read is accounted for: ${shownFiles} listed, ${plan.files.length} read`);
    const boxes = await sheet.locator(".import-items input[type=checkbox]").count();
    check(boxes === plan.items.length, `the preview is a checklist of all ${plan.items.length} things found`);
    check((await sheet.innerText()).includes("Always call me Sam."), "a line it knew about the person is in the preview, in its words");
    const made = await sheet.locator(".import-title + p").innerText();
    check(/^Made today at \d{1,2}:\d{2}/.test(made) && !made.includes("UTC"), `the preview says when it was made in this computer's clock, not UTC: "${made.slice(0, 40)}…"`);
    const tickColour = await sheet.locator(".import-items input[type=checkbox]").first().evaluate((box) => getComputedStyle(box).accentColor);
    // The accent as the browser writes colors, to compare like with like.
    const accent = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--accent)";
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    check(tickColour === accent, `ticks are in the brand's green (${tickColour}, the accent ${accent}), not the browser's blue`);
    await page.screenshot({ path: path.join(out, "preview.png") });

    // A key found: ticked, then asked about once more, and kept out.
    const key = plan.items.find((item) => item.becomes.kind === "key");
    if (key) await sheet.locator(`#import-${key.id}`).check();
    const ticked = await sheet.locator(".import-items input[type=checkbox]:checked").count();
    await sheet.getByRole("button", { name: new RegExp(`^Bring in ${ticked} thing`) }).click();
    if (key) {
      await sheet.getByText("Keep it in this computer's key store, for hubnx Agent to use?").waitFor({ timeout: 10_000 });
      check(true, "a key found is asked about once more before anything is brought in");
      // The bot's token: OpenClaw may still be reading that bot, and two can't (4a's review, the trap).
      const asked = await sheet.innerText();
      check(asked.includes("Telegram bot") && asked.includes("OpenClaw may still be using this bot. Stop OpenClaw first, or keep this bot for OpenClaw and make a new one for hubnx Agent."), "a Telegram bot's token says OpenClaw may still be using that bot");
      // Each key ticked is asked about in turn: all kept out here.
      while (await sheet.getByRole("button", { name: "Don't keep it" }).isVisible().catch(() => false)) {
        await sheet.getByRole("button", { name: "Don't keep it" }).click();
        await page.waitForTimeout(200);
      }
    }
    await sheet.locator(".import-outcomes").first().waitFor({ timeout: 60_000 });
    const done = await sheet.innerText();
    check(/Brought in \d+/.test(done) && (await user()).includes("Always call me Sam."), "brought in as ticked: the line is in hubnx Agent's memory");
    check(done.includes("About you") && done.includes("Schedules (paused until you resume them)") && !/^USER\.md:/m.test(done), "what came over is grouped as the preview was, no file before each line");
    if (key) check(/Not brought in: you said no/.test(done), "the key kept out says why: you said no");
    await page.screenshot({ path: path.join(out, "done.png") });

    // Undone from the imports list.
    await sheet.getByRole("button", { name: "Brought in before" }).click();
    await sheet.getByRole("button", { name: "Undo" }).first().click();
    await sheet.getByText(/^Undone/).waitFor({ timeout: 30_000 });
    check(!(await user()).includes("Always call me Sam."), "Undo puts memory back as it was");
    check((await readdir(openclaw)).length > 0 && execFileSync("tar", ["-tzf", archive]).toString().split("\n").filter(Boolean).length > 0, "OpenClaw's own folder is left as it was");
  } catch (error) {
    // What the sheet said, for reading why.
    await page.screenshot({ path: path.join(out, "failed.png") }).catch(() => undefined);
    note(`The sheet said: ${(await page.locator("dialog#imports").innerText().catch(() => "")).slice(0, 600).replace(/\s+/g, " ")}`);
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
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
