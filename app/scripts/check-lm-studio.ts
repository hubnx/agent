/**
 * LM Studio found as Ollama is (roadmap › Now and next 6), on the scripted stand-in answering on LM Studio's port as
 * LM Studio 0.4 does (stand-in-model.ts): from a fresh profile, "This computer" leads with LM Studio's own AI, by its
 * name and ready without a download; Ollama's card stays below only when Ollama runs too (whichever this computer has
 * now: its model list is only read). Started on it, a reply, the meter, and Settings listing LM Studio's AIs. The
 * screen at every size, light and dark, for the clarity check.
 * Result in surehand/local/lm-studio-check/ (cleared first). Port 1234 must be free (LM Studio closed).
 *
 *   pnpm build && pnpm exec node scripts/check-lm-studio.ts
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ollamaModels } from "@surehand/core/models";
import { launchApp, leftRunning, local, shootEverySize } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "lm-studio-check");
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

const lmStudio = await standInModel();
const ollamaRunning = (await ollamaModels()) !== null;
try {
  const { running, page, close } = await launchApp(null);
  try {
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByRole("button", { name: "Use this computer" }).click();
    const found = page.locator(".choose-card").filter({ has: page.getByRole("heading", { name: "LM Studio" }) });
    await found.waitFor({ timeout: 10_000 });
    check((await page.locator("#choose-lm-studio option").allInnerTexts()).join() === "Scripted stand-in,Second stand-in", "LM Studio's AIs are offered by their own names, the loaded one first, never its embedding model");
    check(await found.getByText("Loaded in LM Studio").isVisible(), "the AI LM Studio has loaded is said to be ready");
    await page.locator("#choose-lm-studio").selectOption("hubnx/scripted-second");
    check(await found.getByText("LM Studio loads it when you start").isVisible(), "one not loaded is said to load when hubnx Agent starts");
    await page.locator("#choose-lm-studio").selectOption("scripted");
    check((await page.getByRole("heading", { name: "Ollama" }).isVisible()) === ollamaRunning, ollamaRunning ? "Ollama, running too, stays a choice below it" : "Ollama, not running here, isn't offered beside LM Studio's ready AI");
    await shootEverySize(running, page, out, "this-computer");
    await page.getByRole("button", { name: "Start with LM Studio" }).click();
    const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
    await box.waitFor({ timeout: 60_000 });
    await box.fill("Hello");
    await box.press("Enter");
    await page.locator(".message.surehand").filter({ hasText: "OK." }).first().waitFor({ timeout: 30_000 });
    check((await page.locator("#meter").innerText()).includes("Running on this computer with LM Studio"), "started on LM Studio, the reply comes from it and the meter says so");
    await page.getByRole("button", { name: "Settings" }).click();
    await page.locator("#settings-model").waitFor({ timeout: 10_000 });
    check((await page.locator("#settings-model option").allInnerTexts()).join() === "Scripted stand-in,Second stand-in", "Settings lists LM Studio's AIs to change to");
    check(await page.getByText("These are the AIs in LM Studio that can use tools.").isVisible(), "Settings says where its AIs come from");
    await page.screenshot({ path: path.join(out, "settings.png") });
    // The AI not loaded yet: hubnx Agent asks LM Studio to load it with the context it needs, and goes on with it.
    await page.locator("#settings-model").selectOption("hubnx/scripted-second");
    await page.getByRole("button", { name: "Use these" }).click();
    await page.locator(".settings-row").getByText("Saved", { exact: true }).first().waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Done" }).click();
    await box.fill("Hello again");
    await box.press("Enter");
    await page.locator(".message.surehand").filter({ hasText: "OK." }).nth(1).waitFor({ timeout: 30_000 });
    check(lmStudio.loaded.join() === "hubnx/scripted-second", `the AI not loaded was loaded by hubnx Agent with its context, and answered (loaded: ${lmStudio.loaded.join() || "none"})`);
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");
} catch (error) {
  failed = true;
  note(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  lmStudio.close();
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
