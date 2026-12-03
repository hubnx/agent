/**
 * Step 2's timed proof through Sign in with ChatGPT (docs/decisions/v1-step2.md › 2b), with a stand-in OpenAI on this
 * computer (stand-in-openai.ts): its sign-in and its Responses API, so nothing reaches OpenAI. The browser's step is
 * the check's: the app's call to open the sign-in page is caught in its main process and answered as a yes. Keys are
 * kept for this run only (run-only-cipher.ts), so the keychain is never reached.
 * - From a fresh profile: the welcome, Get started, Sign in with ChatGPT, the yes, and a first reply, timed.
 * - The sign-in is kept encrypted: the data folder never holds the token as written.
 * Result in surehand/local/sign-in-check/result.txt (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-sign-in.ts
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataFolder, launchApp, leftRunning, local } from "./app-run.ts";
import { standInOpenAI } from "./stand-in-openai.ts";

const out = path.join(local, "sign-in-check");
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

const openai = await standInOpenAI("OK.");
try {
  const started = Date.now();
  const { running, page, close } = await launchApp(null, undefined, { SUREHAND_CHATGPT_ISSUER: openai.base, SUREHAND_OPENAI_BASE: `${openai.base}/v1`, SUREHAND_KEYS_FOR_THIS_RUN: "1" });
  try {
    // The person's browser: what the app asks it to open is kept here instead.
    await running.evaluate(({ shell }) => {
      shell.openExternal = async (url: string) => void ((globalThis as { opened?: string }).opened = url);
    });
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByRole("heading", { name: "Choose the AI hubnx Agent uses" }).waitFor();
    await page.getByRole("button", { name: "Continue with ChatGPT" }).click();
    let opened: string | undefined;
    for (let tries = 0; tries < 100 && !opened; tries++) {
      opened = await running.evaluate(() => (globalThis as { opened?: string }).opened);
      if (!opened) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    check(opened?.startsWith(`${openai.base}/api/accounts/authorize?`) === true, "Continue with ChatGPT opens the sign-in page in the browser");
    await openai.approve(opened!);
    await page.getByRole("heading", { name: "Ask hubnx Agent to do something" }).waitFor({ timeout: 60_000 });
    const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
    await box.fill("Hello");
    await box.press("Enter");
    await page.locator(".message.surehand").filter({ hasText: "OK." }).first().waitFor({ timeout: 60_000 });
    const seconds = Math.round((Date.now() - started) / 1000);
    check(seconds < 180, `from first open to the first reply in ${seconds} s (under 3 minutes)`);
    check((await page.locator("#meter").innerText()).includes("Using your ChatGPT plan"), "the meter says the ChatGPT plan pays");
    // OpenAI's guidelines: "Manage usage" beside it, to ChatGPT's own usage page (0.1.1). Not pressed: it opens a browser.
    check((await page.locator("#meter").getByRole("button", { name: "Manage usage" }).count()) === 1, "the meter offers Manage usage beside it");
    await page.locator("#meter").screenshot({ path: path.join(out, "meter-plan.png") });
    // The plan's own catalog: its first is the default, and Settings offers the rest (core/src/models/chatgpt-models.ts).
    await page.getByRole("button", { name: "Settings" }).click();
    await page.locator("#settings-model").waitFor({ timeout: 10_000 });
    const offered = await page.locator("#settings-model option").allInnerTexts();
    check(offered[0] === "GPT-6.2 Sol" && offered.includes("GPT-6 Luna") && (await page.locator(".settings-cost").first().innerText()) === "Nothing extra to pay", `Settings offers the plan's own models: ${offered.join(" | ")}`);
    await page.getByRole("button", { name: "Done" }).click();
    const kept = await readFile(path.join(dataFolder, "app", "keys.json"), "utf8");
    check(kept.includes("chatgpt-sign-in") && !kept.includes("at-standin") && !kept.includes("rt-standin"), "the sign-in is kept, encrypted: the data folder never holds its tokens as written");
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");
} catch (error) {
  failed = true;
  note(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  openai.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
