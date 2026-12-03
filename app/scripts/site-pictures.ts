/**
 * The website's pictures (the website's words: Home › Picture, Switch from OpenClaw › Pictures): the app
 * itself, each shot cropped to the part a page talks about, at a phone's and a laptop's width, light and dark, into
 * surehand/local/site-pictures/ (cleared first), where the website's own picture script takes them from.
 * - card: Ann's lunch email answered, its reply and receipt (stand-in mail servers on this computer); its laptop shots
 *   are also the README's picture, copied into docs/pictures/;
 * - choose-ai: the first run's three ways to choose the AI;
 * - import-sources, import-preview, import-done: bringing over OpenClaw, from a home folder made for the run, holding
 *   only a real OpenClaw install's folder with fake keys (the openclaw-real-install workflow's, as check-import.ts
 *   reads it), so the app shows "Found at ~/.openclaw" and "Not found in ~/.hermes", never this computer's folders.
 * Hidden, as every check (electron/check-run.ts).
 *
 *   pnpm build && pnpm exec node scripts/site-pictures.ts
 */
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ElectronApplication, Locator, Page } from "playwright-core";
import { launchApp, local } from "./app-run.ts";
import { standInImap, standInSmtp } from "@surehand/core/email";
import { standInModel } from "./stand-in-model.ts";

const folder = path.join(local, "site-pictures");
// Tall enough that nothing a picture shows has to scroll.
const sizes = [{ name: "phone", width: 360, height: 1200 }, { name: "laptop", width: 1280, height: 1000 }] as const;

/** Each theme and width, cropped to the parts given (with a margin), never past the window. */
async function crop(running: ElectronApplication, page: Page, name: string, parts: () => Locator[], options: { readonly top?: number } = {}): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await running.evaluate(({ nativeTheme }, chosen) => {
      nativeTheme.themeSource = chosen;
    }, theme);
    for (const size of sizes) {
      await running.evaluate(({ BrowserWindow }, wanted) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(wanted.width, wanted.height);
      }, size);
      await page.waitForTimeout(400);
      const boxes = (await Promise.all(parts().map((part) => part.boundingBox()))).filter((box) => box !== null);
      if (boxes.length === 0) throw new Error(`NOTHING_TO_CROP: ${name}`);
      const margin = 8;
      const left = Math.max(0, Math.min(...boxes.map((box) => box.x)) - margin);
      // A smaller top margin where text sits just above the part (the sheet's intro over its first source).
      const top = Math.max(0, Math.min(...boxes.map((box) => box.y)) - (options.top ?? margin));
      const right = Math.min(size.width, Math.max(...boxes.map((box) => box.x + box.width)) + margin);
      const bottom = Math.min(size.height, Math.max(...boxes.map((box) => box.y + box.height)) + margin);
      await page.screenshot({ path: path.join(folder, `${name}-${size.name}-${theme}.png`), clip: { x: left, y: top, width: right - left, height: bottom - top } });
    }
  }
}

await rm(folder, { recursive: true, force: true });
await mkdir(folder, { recursive: true });
const model = await standInModel();
try {
  // Ann's lunch email, answered: the card, the reply and its receipt.
  {
    const user = "sam@example.com";
    const password = "abcd efgh ijkl mnop";
    const imap = await standInImap({ user, password, messages: [] });
    const smtp = await standInSmtp({ user, password });
    const answered = async (data: string) => writeFile(path.join(data, "app", "preferences.json"), `${JSON.stringify({ dailyCount: "off", notifications: "not_now" })}\n`);
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, answered, { SUREHAND_EMAIL_SERVERS_FOR_THIS_RUN: JSON.stringify({ imap: { host: imap.host, port: imap.port }, smtp: { host: smtp.host, port: smtp.port } }) });
    try {
      await page.locator("#open-settings").click();
      const settings = page.locator("dialog#settings");
      await settings.getByRole("button", { name: "Connect your email" }).click();
      await settings.locator("#email-address").fill(user);
      await settings.locator("#email-password").fill(password);
      await settings.getByRole("button", { name: "Connect", exact: true }).click();
      await settings.getByText(`Connected: ${user}`).waitFor({ timeout: 30_000 });
      await settings.getByRole("button", { name: "Done", exact: true }).click();
      const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
      await box.fill("Email Ann that lunch is at one");
      await box.press("Enter");
      const card = page.locator('.card[data-waiting="true"]');
      await card.waitFor({ timeout: 60_000 });
      await card.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByText("Sent. Ann knows lunch is at one.").waitFor({ timeout: 60_000 });
      await crop(running, page, "card", () => [page.locator(".message.person").last(), page.locator(".card").last(), page.locator(".receipt").last()]);
    } finally {
      await close();
      await imap.close();
      await smtp.close();
    }
  }
  // The first run's three ways to choose the AI.
  {
    const { running, page, close } = await launchApp(null);
    try {
      await page.getByRole("button", { name: "Get started" }).click();
      await page.locator(".choose-card").first().waitFor({ timeout: 20_000 });
      await crop(running, page, "choose-ai", () => [page.locator(".choose-card").first(), page.locator(".choose-card").last()]);
    } finally {
      await close();
    }
  }
  // Bringing over OpenClaw from a home folder that's the run's own.
  {
    const home = path.join(local, "site-pictures-home");
    await rm(home, { recursive: true, force: true });
    await mkdir(home, { recursive: true });
    const runs = (await readdir(path.join(local, "openclaw-real"))).sort();
    execFileSync("tar", ["-xzf", path.join(local, "openclaw-real", runs.at(-1)!, "openclaw-state.tar.gz"), "-C", home]);
    const { running, page, close } = await launchApp(null, undefined, { HOME: home, SUREHAND_IMPORT_OPENCLAW_FOR_THIS_RUN: path.join(home, ".openclaw"), SUREHAND_IMPORT_HERMES_FOR_THIS_RUN: path.join(home, ".hermes"), SUREHAND_IMPORT_CLAUDE_CODE_FOR_THIS_RUN: path.join(home, ".claude") });
    try {
      await page.getByRole("button", { name: "Bring over your OpenClaw setup" }).click();
      const sheet = page.locator("dialog#imports");
      await sheet.locator('[data-source="openclaw"]').waitFor({ timeout: 20_000 });
      await crop(running, page, "import-sources", () => [sheet.locator('[data-source="openclaw"]'), sheet.locator('[data-source="hermes"]')], { top: 1 });
      await sheet.locator('[data-source="openclaw"]').getByRole("button", { name: "Look at what it has" }).click();
      await sheet.locator(".import-items").first().waitFor({ timeout: 60_000 });
      await crop(running, page, "import-preview", () => [sheet.locator(".import-items").first()]);
      await sheet.getByRole("button", { name: /^Bring in \d+ thing/ }).click();
      while (await sheet.getByRole("button", { name: "Don't keep it" }).isVisible({ timeout: 3_000 }).catch(() => false)) {
        await sheet.getByRole("button", { name: "Don't keep it" }).click();
        await page.waitForTimeout(200);
      }
      await sheet.locator(".import-outcomes").first().waitFor({ timeout: 60_000 });
      // What came of it: its count ("Brought in 9 · not brought in 2") and the first groups under it.
      await crop(running, page, "import-done", () => [sheet.getByText(/^Brought in \d+/).first(), sheet.locator(".import-outcomes").nth(1)]);
    } finally {
      await close();
      await rm(home, { recursive: true, force: true });
    }
  }
} finally {
  model.close();
}
// The README's picture: the website is its own project, so the repo keeps its own copy.
const readmePictures = path.resolve(local, "..", "docs", "pictures");
for (const theme of ["light", "dark"]) await copyFile(path.join(folder, `card-laptop-${theme}.png`), path.join(readmePictures, `card-laptop-${theme}.png`));
console.log(`site pictures in ${folder}; the README's in ${readmePictures}`);
