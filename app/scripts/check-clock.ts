/**
 * Times as the computer's clock shows them (v1-step2.md › Review of 2b, 5), on the scripted stand-in
 * (stand-in-model.ts, port 1234): a card's deadline and Settings' quiet hours, once with this Mac's own clock and once
 * with macOS's 24-hour switch given to that launch alone (`-AppleICUForce24HourTime YES`, read as the app's own
 * setting), so this Mac's own setting is never changed; and a date (the Log's day before today) in the US's order and
 * the UK's, each region given to its launch alone (`-AppleLocale`).
 * Result in surehand/local/clock-check/result.txt (cleared first).
 *
 *   pnpm build && pnpm exec node scripts/check-clock.ts
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { launchApp, leftRunning, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const out = path.join(local, "clock-check");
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

const twelveHour = /\b\d{1,2}:\d{2} [AP]M\b/;
const twentyFourHour = /\b[0-2]\d:\d{2}\b(?! [AP]M)/;

const model = await standInModel().catch(() => null);
if (!model) {
  note("FAILED: LM Studio's port (1234) is in use: close LM Studio, then run this again.");
  process.exit(1);
}
try {
  // Each launch has its own region too, given to that launch alone: the US writes "November 16", the UK "16 November".
  for (const clock of ["12_hour", "24_hour"] as const) {
    const region = clock === "12_hour" ? "en_US" : "en_GB";
    const { page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, {}, [...(clock === "24_hour" ? ["-AppleICUForce24HourTime", "YES"] : ["-AppleICUForce12HourTime", "YES"]), "-AppleLocale", region]);
    const shape = clock === "24_hour" ? twentyFourHour : twelveHour;
    try {
      const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
      await box.fill("Remind me to water the plants every hour");
      await box.press("Enter");
      const deadline = page.getByText(/No answer by .* means no/).first();
      await deadline.waitFor({ timeout: 60_000 });
      const said = await deadline.innerText();
      check(shape.test(said), `${clock}: the card's deadline reads "${said}"`);
      await page.getByRole("button", { name: "Settings" }).click();
      const quiet = await page.locator("#settings-quiet-from option:checked").innerText();
      check(clock === "24_hour" ? quiet === "22:00" : quiet === "10:00 PM", `${clock}: quiet hours start at "${quiet}"`);
      // A date: the Log's day before today, as a heading.
      await page.locator("dialog#settings").getByRole("button", { name: "Done", exact: true }).click();
      await page.getByRole("button", { name: "Log" }).click();
      await page.locator("dialog#log").getByRole("button", { name: "Earlier" }).click();
      const day = page.locator("dialog#log .log-day h3").nth(1);
      await day.waitFor({ timeout: 10_000 });
      const heading = await day.innerText();
      check(region === "en_US" ? /^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}$/.test(heading) : /^[A-Z][a-z]+day, \d{1,2} [A-Z][a-z]+$/.test(heading), `${region}: a date reads "${heading}"`);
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
