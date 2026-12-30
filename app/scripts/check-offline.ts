/**
 * 0.3.2 on the unpackaged app, with a key kept for the run only and an OpenAI address nobody answers (never OpenAI's):
 * a message sent while the AI can't be reached says so and counts nothing toward the month's limit, as the spending
 * record and Settings show; the star line under Settings › Feedback and the Help menu's link open hubnx Agent's page on
 * GitHub (what the app asks the browser to open is kept here instead). Pictures of it and the result in
 * surehand/local/offline-check/.
 *
 *   pnpm build && pnpm exec node scripts/check-offline.ts
 */
import { once } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { words } from "../src/shared/words.ts";
import { dataFolder, launchApp, leftRunning, local, shootEverySize } from "./app-run.ts";

const out = path.join(local, "offline-check");
await mkdir(out, { recursive: true });
/** Typed here, not read from the app: a wrong address there must not pass its own check. */
const ourPage = "https://github.com/hubnx/agent";
const lines: string[] = [];
let failed = false;
const check = (passed: boolean, what: string) => {
  const line = `${passed ? "PASS" : "FAIL"}: ${what}`;
  console.log(line);
  lines.push(line);
  if (!passed) failed = true;
};

/** A port that was free a moment ago: connecting to it is refused, as it is where nothing listens. */
async function closedPort(): Promise<number> {
  const server = createServer().listen(0, "localhost");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

try {
  const { running, page, close } = await launchApp(null, undefined, { SUREHAND_OPENAI_BASE: `http://localhost:${await closedPort()}/v1`, SUREHAND_KEYS_FOR_THIS_RUN: "1" });
  try {
    await running.evaluate(({ shell }) => {
      const seen: string[] = [];
      (globalThis as { opened?: string[] }).opened = seen;
      shell.openExternal = async (url: string) => void seen.push(url);
    });
    /** What the app asked the browser to open so far, once that's as many as expected or five seconds have passed. */
    const opened = async (expected: number) => {
      for (let tries = 0; ; tries++) {
        const seen = await running.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);
        if (seen.length >= expected || tries === 50) return seen;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };

    await page.getByRole("button", { name: words.firstRun.getStarted }).click();
    await page.getByRole("button", { name: words.firstRun.useKey, exact: true }).click();
    await page.locator("#choose-company").selectOption("openai");
    await page.locator("#choose-key").fill("sk-stand-in-key-for-this-check-only");
    await page.locator("#choose-limit").fill("20");
    await page.getByRole("button", { name: words.firstRun.saveAndStart }).click();
    const box = page.getByRole("textbox", { name: /^Message / });
    await box.waitFor({ timeout: 60_000 });
    await box.fill("What's on today?");
    await box.press("Enter");
    await page.getByText("hubnx Agent couldn't reach OpenAI. Check the internet connection, then ask again.").first().waitFor({ timeout: 120_000 });
    check(true, "a message the AI never got says that it couldn't be reached");

    const folder = path.join(dataFolder, "spend");
    const files = (await readdir(folder)).filter((name) => name.endsWith(".jsonl"));
    const record = (await Promise.all(files.map((name) => readFile(path.join(folder, name), "utf8")))).join("").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { kind: string; callId: string; usd: number; basis?: string });
    const settled = record.filter((entry) => entry.kind === "settle");
    const reserved = record.filter((entry) => entry.kind === "reserve");
    const closed = reserved.filter(({ callId, usd }) => {
      const own = settled.filter((entry) => entry.callId === callId);
      return own.length === 1 && own[0]?.basis === "not_billed" && Math.abs(own[0].usd + usd) < 1e-9;
    });
    check(reserved.length >= 2 && settled.length === reserved.length && closed.length === reserved.length, `each of its ${reserved.length} tries is in the spending record, and closed there once, as not billed`);
    // A settle line holds the difference to what was reserved, so a call that cost nothing takes its whole reserve back.
    const counted = record.reduce((sum, entry) => sum + entry.usd, 0);
    check(Math.abs(counted) < 1e-9, `none of them counts: $${counted.toFixed(2)} in all`);

    await page.locator("#open-settings").click();
    const settings = page.locator("dialog#settings");
    await settings.getByText(words.settings.spent("$0.00")).waitFor({ timeout: 10_000 });
    check(true, "Settings says $0.00 was spent this month");

    const star = settings.getByRole("button", { name: words.praise.star });
    await settings.getByText(words.praise.ask).waitFor({ timeout: 10_000 });
    check((await settings.getByRole("button", { name: words.praise.rate }).count()) === 0, "a copy that isn't the Store's says nothing of the Store");
    await star.click();
    check((await opened(1)).join() === ourPage, "the star line under Feedback opens hubnx Agent's page on GitHub");
    await shootEverySize(running, page, out, "feedback", { afterResize: () => star.evaluate((button) => button.scrollIntoView({ block: "center" })) });

    await running.evaluate(({ Menu }, label) => {
      const help = Menu.getApplicationMenu()?.items.find((item) => item.role === "help");
      help?.submenu?.items.find((item) => item.label === label)?.click();
    }, words.appMenu.github);
    check((await opened(2)).join() === [ourPage, ourPage].join(), "so does the Help menu's link");
  } finally {
    await close();
  }
  for (let tries = 0; tries < 50 && leftRunning().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  check(leftRunning().length === 0, "after Quit, no app process is left");
} catch (error) {
  failed = true;
  lines.push(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  console.log(lines.at(-1));
} finally {
  await writeFile(path.join(out, "result.txt"), `${lines.join("\n")}\n`);
}
process.exit(failed ? 1 : 0);
