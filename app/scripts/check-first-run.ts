/**
 * The first run, end to end, on this computer's AI (docs/decisions/v1-step2.md › 2b), with a stand-in Ollama on its
 * own port (stand-in-model.ts): no key, so the keychain is never reached, and nothing leaves the computer.
 * - From a fresh profile: the welcome, Get started, the model this computer's memory suggests (already downloaded),
 *   Start, and a first reply, timed.
 * - Then switching the AI from Settings: the AI before writes a handover, the conversation starts fresh from it, and
 *   the thread says so ("Switched to Ollama · … picked up where you left off").
 * - The local AI's speed (v1-step8.md › 3): the first run's "slow here" line only where no graphics chip the AI can use
 *   is known (an Intel Mac); the stronger AI offered after three quick replies while the stand-in says the model sits
 *   in a graphics chip and the run stands in for an Apple chip (only there is it offered); then a fresh profile where
 *   it sits on the processor and each reply takes 20 s: no offer, and Settings says each tier is slow.
 * Result in surehand/local/first-run-check/result.txt (cleared first). Ollama itself must not be running.
 *
 *   pnpm build && pnpm exec node scripts/check-first-run.ts
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { totalmem } from "node:os";
import path from "node:path";
import { firstLocalModel, isAppleSilicon, knownWithoutGraphicsChip, localModelFor } from "@surehand/core/models";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "first-run-check");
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

const suggested = firstLocalModel(totalmem());
const stronger = localModelFor(totalmem());
const ollama = await standInModel({ asOllama: [suggested.model] }).catch(() => null);
if (!ollama) {
  note("FAILED: Ollama's port (11434) is in use: stop Ollama, then run this again.");
  process.exit(1);
}
// A stand-in for the daily count's address (v1-step8.md › Decided 4): every request it gets is kept, to see exactly
// what was sent. Port 4158, in hubnx Agent's block.
const counted: URL[] = [];
const countServer = createServer((request, response) => {
  counted.push(new URL(request.url ?? "/", "http://127.0.0.1:4158"));
  response.end();
});
await new Promise<void>((resolve) => countServer.listen(4158, "127.0.0.1", resolve));
try {
  const started = Date.now();
  const { page, close } = await launchApp(null, undefined, { SUREHAND_COUNT_FOR_THIS_RUN: "http://127.0.0.1:4158/c", SUREHAND_APPLE_CHIP_FOR_THIS_RUN: "1" });
  try {
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByRole("heading", { name: "Choose the AI hubnx Agent uses" }).waitFor();
    check(!(await page.locator(".composer-bar").isVisible()), "no message box until an AI is chosen");
    await page.getByRole("button", { name: "Use this computer" }).click();
    check(await page.getByText(suggested.name).first().isVisible(), `this computer's memory suggests ${suggested.name}`);
    // Standing in for an Apple chip, the run's core knows a graphics chip is there: nothing is said before a reply.
    check(!(await page.getByText("On this computer the free AI is slow").isVisible()), "on an Apple chip, nothing is said of speed before a reply is measured");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await page.getByRole("heading", { name: "Ask hubnx Agent to do something" }).waitFor({ timeout: 60_000 });
    const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
    // A starter job fills the box, its first part to fill selected, for the person to finish.
    await page.getByRole("button", { name: /Remind me/ }).click();
    const filled = await box.evaluate((field: HTMLTextAreaElement) => ({ text: field.value, selected: field.value.slice(field.selectionStart, field.selectionEnd) }));
    check(filled.text.startsWith("Remind me to [what]") && filled.selected === "[what]", `a starter job fills the box with "${filled.selected}" selected`);
    check(await page.getByText("Example · nothing will be sent").isVisible(), "the example card is marked as an example");
    await box.fill("Hello");
    await box.press("Enter");
    await page.locator(".message.surehand").filter({ hasText: "OK." }).first().waitFor({ timeout: 60_000 });
    const seconds = Math.round((Date.now() - started) / 1000);
    check(seconds < 180, `from first open to the first reply in ${seconds} s (under 3 minutes)`);
    check((await page.locator("#meter").innerText()).includes("Running on this computer with Ollama"), "the meter says who pays");
    const copy = ollama.created[0] as { from?: string; parameters?: { num_ctx?: number } } | undefined;
    check(copy?.from === suggested.model && copy.parameters?.num_ctx === suggested.contextTokens, `the model runs with hubnx Agent's context, ${suggested.contextTokens} tokens (Ollama's own default is 4K)`);

    // The daily count, asked once, under the first reply: the stronger AI isn't offered before three replies.
    const countAsk = page.locator(".nudge").filter({ hasText: "Help us see whether hubnx Agent is worth building on?" });
    await countAsk.waitFor({ timeout: 30_000 });
    check((await countAsk.locator("p").first().innerText()) === "Help us see whether hubnx Agent is worth building on? Once a day it would send a random number that isn't linked to you, its version and whether this is a Mac, Windows or Linux computer. Nothing about you, your files or your messages. You can turn it off in Settings.", "the daily count is asked once, in its decided words, under the first reply");
    check(counted.length === 0, "nothing is counted before the person chooses");
    await countAsk.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(out, "daily-count-ask.png") });
    await countAsk.getByRole("button", { name: "Yes, count me" }).click();
    for (let tries = 0; tries < 50 && counted.length === 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
    const sent = counted[0];
    check(sent !== undefined && sent.pathname === "/c" && [...sent.searchParams.keys()].join() === "i,v,s" && /^[0-9a-f]{32}$/.test(sent.searchParams.get("i") ?? "") && sent.searchParams.get("s") === "mac", `"Yes, count me" sends the day's count at once: a random number, the version and the kind of computer, nothing else (${sent?.search ?? "none"})`);
    check(!(await page.getByText("A stronger AI fits this computer").isVisible()), "no stronger AI offered after one reply: its speed is measured over three");

    // A stronger model this computer fits: offered once, after three quick replies on the graphics chip, downloaded
    // while hubnx Agent works on, then one ask to switch, and the conversation goes on with it.
    if (stronger.model !== suggested.model) {
      for (const [index, more] of ["One more", "And another"].entries()) {
        await box.fill(more);
        await box.press("Enter");
        await page.locator(".message.surehand").filter({ hasText: "OK." }).nth(index + 1).waitFor({ timeout: 60_000 });
      }
      const offer = page.locator(".nudge").filter({ hasText: "A stronger AI fits this computer" });
      await offer.waitFor({ timeout: 30_000 });
      check(true, `under the third reply: "${(await offer.locator("p").first().innerText()).slice(0, 80)}…"`);
      await page.screenshot({ path: path.join(out, "stronger-offer.png") });
      await offer.getByRole("button", { name: "Download in the background" }).click();
      await page.getByText("The stronger AI is ready").waitFor({ timeout: 60_000 });
      const switching = Date.now();
      await page.getByRole("button", { name: "Switch to it" }).click();
      // The box goes once hubnx Agent runs on the new model: a message sent before would be refused, kept in the box.
      await page.getByText("The stronger AI is ready").waitFor({ state: "detached", timeout: 60_000 });
      check(Date.now() - switching < 10_000, `the switch done in ${((Date.now() - switching) / 1000).toFixed(1)} s`);
      await page.locator(".message.person").filter({ hasText: "Hello" }).first().waitFor({ timeout: 60_000 });
      await box.fill("And now?");
      await box.press("Enter");
      await page.locator(".message.surehand").filter({ hasText: "OK." }).nth(3).waitFor({ timeout: 60_000 });
      const strongerCopy = ollama.created.find((each) => (each as { from?: string }).from === stronger.model) as { parameters?: { num_ctx?: number } } | undefined;
      check(strongerCopy?.parameters?.num_ctx === stronger.contextTokens, `switched to ${stronger.name}, with its context, the conversation going on (the first message still above)`);
    }

    await page.getByRole("button", { name: "Settings" }).click();
    const dailySwitch = page.getByRole("switch", { name: "Daily count" });
    check(await dailySwitch.isChecked(), "Settings › About shows the daily count on");
    await dailySwitch.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(out, "daily-count-setting.png") });
    await page.keyboard.press("Escape");

    // Switching the AI from Settings: a handover, a fresh start, the divider.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Change the AI" }).click();
    await page.getByText("Switching starts a fresh conversation").waitFor();
    check(await page.locator(".choose-option").filter({ hasText: "In use now" }).filter({ hasText: "This computer" }).isVisible(), "switching marks the AI in use");
    await page.getByRole("button", { name: "Use this computer" }).click();
    await page.getByRole("button", { name: "Start", exact: true }).click();
    const divider = page.locator(".fresh-start");
    await divider.waitFor({ timeout: 60_000 });
    const said = await divider.innerText();
    check(/Switched to Ollama · .* · hubnx Agent still remembers you, and picked up where you left off/.test(said), `the thread says the switch: "${said}"`);
    check(await page.getByText("Hello", { exact: true }).isVisible(), "the old messages stay above the divider");
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");

  // The same first reply where the model sits on the processor and takes 20 s: measured slow, so no stronger AI is
  // offered unasked, and Settings says each tier is slow here, the ones above "slower still".
  ollama.onGraphicsChip = false;
  ollama.replyDelayMs = 20_500;
  {
    // This computer as it is: on an Intel Mac, the first run says the free AI is slow before anything is downloaded.
    const { page, close } = await launchApp(null);
    try {
      await page.getByRole("button", { name: "Get started" }).click();
      await page.getByRole("button", { name: "Use this computer" }).click();
      const intel = knownWithoutGraphicsChip(process.platform, isAppleSilicon);
      check((await page.getByText("On this computer the free AI is slow").isVisible()) === intel, intel ? "an Intel Mac is told, before any download, that the free AI is slow here" : "nothing is said of speed before a reply on a computer that may have a graphics chip");
      await page.screenshot({ path: path.join(out, "this-computer.png") });
      await page.getByRole("button", { name: "Start", exact: true }).click();
      const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
      await box.waitFor({ timeout: 60_000 });
      await box.fill("Hello");
      await box.press("Enter");
      await page.locator(".message.surehand").filter({ hasText: "OK." }).first().waitFor({ timeout: 90_000 });
      await page.waitForTimeout(3_000);
      check(!(await page.getByText("A stronger AI fits this computer").isVisible()), "on the processor, no stronger AI is offered under the reply");
      await page.getByRole("button", { name: "Settings" }).click();
      const speed = page.locator(".settings-speed").first();
      await speed.waitFor({ timeout: 10_000 });
      const said = await speed.innerText();
      check(said === "Slow on this computer: about 20 seconds a reply", `Settings under the model in use: "${said}"`);
      const choices = page.locator("#settings-model option");
      if ((await choices.count()) > 1) {
        await page.locator("#settings-model").selectOption({ index: (await choices.count()) - 1 });
        const above = await speed.innerText();
        check(above.startsWith("Slower still: about "), `Settings under the strongest that fits: "${above}"`);
      }
      await speed.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(out, "slow-here-settings.png") });
    } finally {
      await close();
    }
  }
} catch (error) {
  failed = true;
  note(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  ollama.close();
  countServer.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
