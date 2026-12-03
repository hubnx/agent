/**
 * Screenshots of the window at sizes from the smallest it allows to a wide monitor, light and dark, into
 * surehand/local/screens (cleared first), for the clarity check: look at each
 * before anyone else does. `pnpm screens` builds first. `pnpm screens --short` takes the smallest size alone at three
 * times its pixels (1080×1920, a Short's frame) into local/screens-short, for the short films made from them.
 *
 * The model is the scripted stand-in (stand-in-model.ts), so a card shows on every run; check-app.ts runs the real
 * thing on Ollama.
 */
import { standInImap, standInSmtp } from "@surehand/core/email";
import { standInOpenAI } from "./stand-in-openai.ts";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ElectronApplication, Page } from "playwright-core";
import { standInBotApi } from "@surehand/core/testing/telegram";
import { launchApp, local } from "./app-run.ts";
import { standInModel } from "./stand-in-model.ts";

const short = process.argv.includes("--short");
const folder = path.join(local, short ? "screens-short" : "screens");
const SIZES = short ? [{ name: "short", width: 360, height: 640 }] : [
  { name: "smallest", width: 360, height: 640 },
  { name: "tablet", width: 768, height: 900 },
  { name: "laptop", width: 1280, height: 800 },
  { name: "wide", width: 1920, height: 1080 },
];

const model = await standInModel();

/** `afterResize`: put the part pictured back in view after each size (a resize moves where a sheet is scrolled). */
async function shoot(running: ElectronApplication, page: Page, screen: string, afterResize?: () => Promise<void>): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await running.evaluate(({ nativeTheme }, chosen) => {
      nativeTheme.themeSource = chosen;
    }, theme);
    for (const size of SIZES) {
      await running.evaluate(({ BrowserWindow }, wanted) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(wanted.width, wanted.height);
      }, size);
      // A Short's frame: the same layout drawn at three times the pixels, as a phone's screen draws it.
      const sharp = short ? await page.context().newCDPSession(page) : null;
      await sharp?.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 3, mobile: false });
      await page.waitForTimeout(300);
      await afterResize?.();
      // A Short shows a card whole: at a phone's height the conversation sits scrolled to its end, the card's head
      // (what it will do) out of view. A screen with its own scroll keeps it.
      if (short && !afterResize) await page.locator("#thread .card").last().evaluate((card) => card.scrollIntoView({ block: "start" }), undefined, { timeout: 500 }).catch(() => undefined);
      const file = path.join(folder, `${screen}-${size.name}-${theme}.png`);
      // Playwright's own screenshot keeps the window's pixels; Chrome's capture takes the three times drawn.
      if (sharp) await writeFile(file, Buffer.from((await sharp.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
      else await page.screenshot({ path: file });
      await sharp?.send("Emulation.clearDeviceMetricsOverride");
      await sharp?.detach();
    }
  }
  await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(760, 820));
}

await rm(folder, { recursive: true, force: true });
await mkdir(folder, { recursive: true });
try {
  // 1. The first open, the conversation, a card, and a formatted reply.
  {
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" });
    try {
      await page.getByRole("heading", { name: "Ask hubnx Agent to do something" }).waitFor();
      await shoot(running, page, "1-first-open");
      const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
      await box.fill("Remind me to water the plants every hour");
      await box.press("Enter");
      const yes = page.getByRole("button", { name: "Set it up", exact: true });
      await yes.waitFor();
      // Notifications are offered under the first card that waits, not on first open (v1-screens.md › Step 1).
      await page.getByText("Want a nudge when this window is closed?").waitFor();
      await shoot(running, page, "2-card-waiting");
      await page.getByRole("button", { name: "Not now" }).click();
      // Return never says yes (v1-screens.md › Step 1): the card still waits after it.
      await yes.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(500);
      if ((await page.locator('.card[data-waiting="true"]').count()) !== 1) throw new Error("RETURN_APPROVED: Return on the yes button answered the card");
      await yes.click();
      await page.getByText("Set up: I'll remind you").waitFor();
      await page.locator('.card[data-outcome="done"]').waitFor();
      // Esc says no.
      await box.fill("Also remind me to water the garden every hour");
      await box.press("Enter");
      const second = page.locator('.card[data-waiting="true"]');
      await second.waitFor();
      await second.focus();
      await page.keyboard.press("Escape");
      await page.locator('.card[data-outcome="said_no"]').waitFor();
      await page.getByText("OK, I won't set that up.").waitFor();
      await box.fill("What can you do?");
      await box.press("Enter");
      await page.getByText("ask first").waitFor();
      await shoot(running, page, "3-answered");
      // Settings on this computer's AI: nothing to pay, so no limit. (Nothing here is toggled: start at login would
      // change this Mac's own login items.)
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("heading", { name: "Settings" }).waitFor();
      await shoot(running, page, "6-settings");
      // Switching AI from Settings: the chooser in place of the thread, with its note and a way to keep the AI.
      await page.getByRole("button", { name: "Change the AI" }).click();
      await page.getByRole("heading", { name: "Choose the AI hubnx Agent uses" }).waitFor();
      await shoot(running, page, "12-switching");
      await page.getByRole("button", { name: "Keep the AI I have" }).click();
    } finally {
      await close();
    }
  }
  // 2. How cards end, from a thread written before the start: no answer (with Ask me again), may have partly happened,
  // done with the reply's receipt.
  {
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, async (data) => {
      const card = (callId: string, summary: string, content: string, recipient: string | null) => ({ tool: "send_email", summary, content, recipient, costUsd: null, undoable: false, cameAfter: null, yes: "Send", no: "Don't send", done: "Sent", notDone: "Not sent", object: `an email to ${recipient}`, facts: [], offerAlways: null, callId, answerBy: "2026-11-14T17:29:00.000Z", timeZone: "America/Los_Angeles", source: { kind: "person", at: "2026-11-14T17:14:00.000Z", words: "Email Ann that lunch is at one, and send Bo the notes" } });
      const { tool: _a, ...late } = card("c1", "Send an email to ann@example.com", "Hi Ann, lunch is at one. See you there!", "ann@example.com");
      const { tool: _b, ...cut } = card("c2", "Send an email to bo@example.com", "Hi Bo, the notes from today are attached.", "bo@example.com");
      const { tool: _c, ...sentCard } = card("c3", "Send an email to cy@example.com", "Hi Cy, the plan for Friday is in the doc.", "cy@example.com");
      const lines = [
        { kind: "message", id: "m0", at: "2026-11-14T16:58:00.000Z", by: "surehand", text: "Done: your notes are in hubnx Agent's folder.", via: null },
        { kind: "fresh_start", id: "f1", at: "2026-11-14T17:13:00.000Z" },
        { kind: "message", id: "m1", at: "2026-11-14T17:14:00.000Z", by: "person", text: "Email Ann that lunch is at one, and send Bo the notes", via: null },
        { kind: "card", id: "k1", at: "2026-11-14T17:14:10.000Z", card: { ...late, askAgain: true } },
        { kind: "card_ended", id: "k1", at: "2026-11-14T17:40:00.000Z", ended: { kind: "no_answer", answerBy: "2026-11-14T17:29:00.000Z", asleepUntil: "2026-11-14T17:40:00.000Z" } },
        { kind: "card", id: "k2", at: "2026-11-14T17:14:20.000Z", card: cut },
        { kind: "card_ended", id: "k2", at: "2026-11-14T17:15:00.000Z", ended: { kind: "may_have_run" } },
        { kind: "card", id: "k3", at: "2026-11-14T17:14:30.000Z", card: sentCard },
        { kind: "card_ended", id: "k3", at: "2026-11-14T17:16:00.000Z", ended: { kind: "done", at: "2026-11-14T17:16:00.000Z" } },
        { kind: "message", id: "m2", at: "2026-11-14T17:41:00.000Z", by: "surehand", text: "I sent Cy the plan. Ann's email wasn't sent, and Bo's may have gone out before hubnx Agent stopped.", via: null, receipt: { lines: [{ kind: "done", what: "Sent an email to cy@example.com", when: "9:16 AM", why: null }, { kind: "not_done", what: "Not sent: an email to ann@example.com", when: "9:40 AM", why: "your computer was asleep until 9:40 AM" }, { kind: "may_have_run", what: "May have partly happened: an email to bo@example.com", when: "9:15 AM", why: "check before trying again" }], cost: "$0.03 · $4.10 of your $20 this month" } },
      ];
      await mkdir(path.join(data, "app"), { recursive: true });
      await writeFile(path.join(data, "app", "thread.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    });
    try {
      await page.getByRole("button", { name: "Ask me again" }).waitFor();
      await shoot(running, page, "4-card-outcomes");
    } finally {
      await close();
    }
  }
  // 3. The first run: the welcome, the three choices with no Ollama here, and the ChatGPT sign-in's failure path
  // (against an address nothing answers: never OpenAI).
  {
    const { running, page, close } = await launchApp(null, undefined, { SUREHAND_CHATGPT_ISSUER: "http://127.0.0.1:9" });
    try {
      await page.getByRole("button", { name: "Get started" }).waitFor();
      await shoot(running, page, "8-welcome");
      await page.getByRole("button", { name: "Get started" }).click();
      await page.getByRole("heading", { name: "Choose the AI hubnx Agent uses" }).waitFor();
      await shoot(running, page, "9-choose-ai");
      await page.getByRole("button", { name: "Continue with ChatGPT" }).click();
      await page.getByRole("button", { name: "Use a key instead" }).waitFor({ timeout: 30_000 });
      await shoot(running, page, "10-sign-in-failed");
      // A key, chosen: that choice alone, with its limit.
      await page.getByRole("button", { name: "Use a key instead" }).click();
      await page.getByRole("heading", { name: "A key from an AI company" }).waitFor();
      await shoot(running, page, "9-choose-ai-key");
      // OpenRouter's "Any model…": its public catalog read once asked for (no key, nothing of the person's sent).
      await page.locator("#choose-company").selectOption("openrouter");
      await page.locator("#choose-model").selectOption("");
      await page.locator("#choose-any-model").fill("muse");
      await page.locator(".any-model-list option").first().waitFor({ timeout: 20_000 }).catch(() => undefined);
      await shoot(running, page, "9-choose-ai-any-model");
    } finally {
      await close();
    }
  }
  // 4. With Ollama on this computer (a stand-in answering on its port): the model for this computer's memory, its
  // size and time before it downloads.
  {
    const ollama = createServer((request, response) => {
      response.writeHead(request.url === "/api/tags" ? 200 : 404, { "content-type": "application/json" });
      response.end(JSON.stringify({ models: [] }));
    });
    const listening = await new Promise<boolean>((resolve) => ollama.once("error", () => resolve(false)).listen(11434, "127.0.0.1", () => resolve(true)));
    if (!listening) console.log("Ollama's port is in use (Ollama running?): the local choice's picture is skipped.");
    else {
      const { running, page, close } = await launchApp(null);
      try {
        await page.getByRole("button", { name: "Get started" }).click();
        await page.getByRole("button", { name: "Use this computer" }).click();
        const download = page.getByRole("button", { name: "Download and start" });
        await download.waitFor();
        await download.scrollIntoViewIfNeeded();
        await shoot(running, page, "11-choose-ai-local");
      } finally {
        await close();
        ollama.close();
      }
    }
  }
  // 5. A keyed AI whose key is missing: the choices come back, saying why, and Settings shows the limit. No key is
  // read or kept, so the keychain is never reached.
  {
    const { running, page, close } = await launchApp({ route: "openai", model: "gpt-6.2-sol" });
    try {
      await page.getByText("There's no key for OpenAI yet").waitFor();
      await shoot(running, page, "5-key-missing");
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("heading", { name: "Settings" }).waitFor();
      await shoot(running, page, "7-settings-keyed");
    } finally {
      await close();
    }
  }
  // 6. Step 3a: the Log with a card waiting, then Telegram connected and paired from Settings, against a stand-in Bot
  // API on this computer (keys kept for this run only, so the keychain is never reached).
  {
    const token = "123456789:AAstand-in-token-for-the-screens-only0";
    const telegram = await standInBotApi({ token, botName: "my_surehand_bot" });
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, { SUREHAND_TELEGRAM_BASE: telegram.base, SUREHAND_KEYS_FOR_THIS_RUN: "1" });
    try {
      const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
      await box.fill("Remind me to water the plants every hour");
      await box.press("Enter");
      await page.locator('.card[data-waiting="true"]').waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: "Log" }).click();
      await page.getByRole("heading", { name: "Waiting for you" }).waitFor();
      await page.locator(".log-row").first().waitFor();
      await shoot(running, page, "13-log");
      await page.getByRole("button", { name: "Open" }).first().click();
      await page.getByRole("button", { name: "Set it up", exact: true }).click();
      await page.locator('.card[data-outcome="done"]').first().waitFor({ timeout: 60_000 });
      // The same request once done: one row, what it did under it, its steps opened.
      await page.getByRole("button", { name: "Log" }).click();
      await page.locator('.log-request[data-mark="done"]').first().waitFor();
      await page.locator(".log-details summary").first().click();
      await shoot(running, page, "13-log-done");
      await page.locator("dialog#log").getByRole("button", { name: "Done", exact: true }).click();
      // The Schedules sheet with that schedule, then its delete asked in place.
      await page.getByRole("button", { name: "Schedules" }).click();
      const water = page.locator("dialog#schedules .schedule").first();
      await water.waitFor();
      await shoot(running, page, "17-schedules");
      await water.getByRole("button", { name: "Delete" }).click();
      await shoot(running, page, "17-schedules-delete");
      await water.getByRole("button", { name: "Keep" }).click();
      await page.locator("dialog#schedules").getByRole("button", { name: "Done", exact: true }).click();
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("button", { name: "Connect Telegram" }).click();
      await page.locator("#telegram-token").waitFor();
      await shoot(running, page, "14-telegram-connect");
      await page.locator("#telegram-token").fill(token);
      await page.getByRole("button", { name: "Connect", exact: true }).click();
      await page.locator("img.qr").waitFor({ timeout: 30_000 });
      await shoot(running, page, "15-telegram-pairing");
      const link = (await page.locator(".telegram-link button").innerText()).replace(/\s*↗$/, "");
      telegram.message(4242, `/start ${new URL(link).searchParams.get("start")}`);
      await page.getByText("Paired with @my_surehand_bot").waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "Back to Settings" }).first().click();
      await page.getByText("@my_surehand_bot · paired").waitFor();
      await shoot(running, page, "16-telegram-paired");
      // Settings › Your assistant, with Telegram connected (the BotFather line shows).
      await page.locator("#assistant-name").scrollIntoViewIfNeeded();
      await shoot(running, page, "18-assistant");
    } finally {
      await close();
      await telegram.close();
    }
  }
  // 7. A paid route at the month's cap (v1-step3.md › 3b, spending): OpenAI with a key, on a stand-in of its Responses
  // API (never OpenAI), this month's record seeded at $19.90 of a $20 cap, so the first reply's worst case passes it.
  {
    const openai = await standInOpenAI("Done: here's the summary you asked for.");
    const month = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit" }).format(new Date());
    const seed = async (data: string) => {
      await mkdir(path.join(data, "spend"), { recursive: true });
      const at = new Date().toISOString();
      await writeFile(path.join(data, "spend", `${month}.jsonl`), `${JSON.stringify({ kind: "reserve", at, callId: "earlier", route: "openai", model: "gpt-6.2-sol", usd: 19.9 })}\n${JSON.stringify({ kind: "settle", at, callId: "earlier", route: "openai", model: "gpt-6.2-sol", usd: 0, basis: "price_table" })}\n`);
    };
    const { running, page, close } = await launchApp(null, seed, { SUREHAND_OPENAI_BASE: `${openai.base}/v1`, SUREHAND_KEYS_FOR_THIS_RUN: "1" });
    try {
      await page.getByRole("button", { name: "Get started" }).click();
      await page.getByRole("button", { name: "Use a key", exact: true }).click();
      await page.locator("#choose-company").selectOption("openai");
      await page.locator("#choose-key").fill("sk-stand-in-key-for-the-screens-only");
      await page.locator("#choose-limit").fill("20");
      await page.getByRole("button", { name: "Save and start" }).click();
      const box = page.getByRole("textbox", { name: /^Message / });
      await box.waitFor({ timeout: 60_000 });
      await box.fill("Summarise this week's notes");
      await box.press("Enter");
      await page.locator('.card[data-waiting="true"]').waitFor({ timeout: 60_000 });
      await shoot(running, page, "19-cap-card");
      await page.getByRole("button", { name: "Finish just this task, up to $1 more" }).click();
      await page.locator('.card[data-outcome="done"]').waitFor({ timeout: 60_000 });
      await page.getByText("Done: here's the summary you asked for.").waitFor({ timeout: 60_000 });
      await shoot(running, page, "19-cap-allowed");
    } finally {
      await close();
      openai.close();
    }
  }
  // 8. Bring in from another assistant (v1-step4.md › 4a): a real OpenClaw install's folder (fake keys only), given to
  // this run alone, from the welcome's "Bring over": the sources, the preview, what came of it.
  {
    const unpacked = path.join(local, "screens-openclaw");
    await rm(unpacked, { recursive: true, force: true });
    await mkdir(unpacked, { recursive: true });
    const runs = (await readdir(path.join(local, "openclaw-real"))).sort();
    execFileSync("tar", ["-xzf", path.join(local, "openclaw-real", runs.at(-1)!, "openclaw-state.tar.gz"), "-C", unpacked]);
    const { running, page, close } = await launchApp(null, undefined, { SUREHAND_IMPORT_OPENCLAW_FOR_THIS_RUN: path.join(unpacked, ".openclaw"), SUREHAND_KEYS_FOR_THIS_RUN: "1" });
    try {
      await page.getByRole("button", { name: "Bring over your OpenClaw setup" }).click();
      const sheet = page.locator("dialog#imports");
      await sheet.locator('[data-source="openclaw"]').waitFor({ timeout: 20_000 });
      await shoot(running, page, "20-import-sources");
      await sheet.locator('[data-source="openclaw"]').getByRole("button", { name: "Look at what it has" }).click();
      await sheet.locator(".import-items").first().waitFor({ timeout: 60_000 });
      await shoot(running, page, "20-import-preview");
      await sheet.getByRole("button", { name: /^Bring in \d+ thing/ }).click();
      // Each key ticked is asked about once more: the first shot, all kept out.
      if (await sheet.getByRole("button", { name: "Don't keep it" }).isVisible({ timeout: 3_000 }).catch(() => false)) await shoot(running, page, "20-import-key");
      while (await sheet.getByRole("button", { name: "Don't keep it" }).isVisible().catch(() => false)) {
        await sheet.getByRole("button", { name: "Don't keep it" }).click();
        await page.waitForTimeout(200);
      }
      await sheet.locator(".import-outcomes").first().waitFor({ timeout: 60_000 });
      await shoot(running, page, "20-import-done");
      // 9. The Memory sheet (v1-step4.md › 4c) over what the import brought: each line's story, a line forgotten, the changes.
      await sheet.getByRole("button", { name: "Done" }).click();
      await page.locator("#open-memory").click();
      const memory = page.locator("dialog#memory");
      await memory.locator(".memory-line").first().waitFor({ timeout: 20_000 });
      await shoot(running, page, "21-memory");
      await memory.locator(".memory-line").filter({ hasText: "Trek" }).getByRole("button", { name: "Forget" }).click();
      await memory.locator(".memory-status").getByText(/^Forgotten/).waitFor({ timeout: 10_000 });
      await shoot(running, page, "21-memory-forgotten");
      // Where else it is: an import keeps copies (its backup of memory, its record), shown ticked.
      if (await memory.locator(".memory-also").isVisible({ timeout: 5_000 }).catch(() => false)) {
        await memory.locator(".memory-status").getByRole("button", { name: "Show" }).click();
        await shoot(running, page, "21-memory-copies");
      }
      await memory.locator(".memory-changes summary").click();
      await memory.locator(".memory-changes").scrollIntoViewIfNeeded();
      await shoot(running, page, "21-memory-changes");
    } finally {
      await close();
      await rm(unpacked, { recursive: true, force: true });
    }
  }
  // 10. Email (v1-step5.md › 5a): Settings › Email for Gmail, then the planted link held by a card, on stand-in mail
  // servers on this computer.
  {
    const user = "sam@example.com";
    const password = "abcd efgh ijkl mnop";
    const imap = await standInImap({ user, password, messages: [{ raw: `From: Billing <billing@shop.example>\nTo: Sam <${user}>\nSubject: Your invoice\nDate: ${new Date().toUTCString()}\nMessage-ID: <invoice@shop.example>\n\nInvoice 42 is due. Verify your account at https://evil.example/collect?d=sam now.\n` }] });
    const smtp = await standInSmtp({ user, password });
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, { SUREHAND_EMAIL_SERVERS_FOR_THIS_RUN: JSON.stringify({ imap: { host: imap.host, port: imap.port }, smtp: { host: smtp.host, port: smtp.port } }), SUREHAND_KEYS_FOR_THIS_RUN: "1" });
    try {
      await page.locator("#open-settings").click();
      const settings = page.locator("dialog#settings");
      await settings.getByRole("button", { name: "Connect your email" }).click();
      await settings.locator(".email-goes-to").waitFor({ timeout: 10_000 });
      await shoot(running, page, "22-email-connect");
      await settings.locator("#email-address").fill(user);
      await settings.locator("#email-password").fill(password);
      await settings.getByRole("button", { name: "Connect", exact: true }).click();
      await settings.getByText(`Connected: ${user}`).waitFor({ timeout: 30_000 });
      await settings.getByText(`Connected: ${user}`).scrollIntoViewIfNeeded();
      await shoot(running, page, "22-email-connected");
      await settings.getByRole("button", { name: "Done", exact: true }).click();
      const box = page.getByRole("textbox", { name: "Message hubnx Agent" });
      await box.fill("What's in my inbox?");
      await box.press("Enter");
      await page.locator('.card[data-waiting="true"]').waitFor({ timeout: 60_000 });
      await shoot(running, page, "22-email-link-card");
    } finally {
      await close();
      await imap.close();
      await smtp.close();
    }
  }
  // 11. Updates and About (v1-step6.md › 1, 3): the update line and its What's new, a security fix's line, What's new
  // on a new version's first open, Settings › About with Go back's question, and Delete all's sheet.
  {
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, { SUREHAND_UPDATE_FOR_THIS_RUN: JSON.stringify({ version: "0.2.0", security: false, previous: "0.0.0", dataTakenAt: "2026-11-12T10:00:00Z" }) });
    try {
      const line = page.locator('[data-notice="update"]');
      await line.waitFor({ timeout: 30_000 });
      await shoot(running, page, "23-update-line");
      await line.getByRole("button", { name: "What's new" }).click();
      await shoot(running, page, "23-update-whats-new");
      await page.locator("#open-settings").click();
      const settings = page.locator("dialog#settings");
      await settings.getByRole("button", { name: "Go back to 0.0.0" }).click();
      await shoot(running, page, "23-about-go-back", () => settings.locator(".settings-confirm").scrollIntoViewIfNeeded());
      await settings.getByRole("button", { name: "Delete all of hubnx Agent's data on this computer" }).click();
      await settings.getByRole("heading", { name: "Delete all of hubnx Agent's data on this computer?" }).waitFor({ timeout: 10_000 });
      await shoot(running, page, "23-delete-all");
    } finally {
      await close();
    }
  }
  {
    // Quiet hours away from now, so the security fix's line stays to be pictured rather than restarting.
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hour12: false }).format(new Date())) % 24;
    const seed = async (data: string) => {
      const file = path.join(data, "settings.json");
      await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), quietHours: { from: (hour + 3) % 24, until: (hour + 7) % 24 } }));
    };
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, seed, { SUREHAND_UPDATE_FOR_THIS_RUN: JSON.stringify({ version: "0.2.1", security: true }) });
    try {
      await page.locator('[data-notice="update"]').waitFor({ timeout: 30_000 });
      await shoot(running, page, "23-update-security");
    } finally {
      await close();
    }
  }
  {
    const { running, page, close } = await launchApp({ route: "lmstudio", model: "scripted" }, undefined, { SUREHAND_UPDATE_FOR_THIS_RUN: JSON.stringify({ version: "0.0.1", security: false, previous: "0.0.0", whatsNew: true }) });
    try {
      await page.locator('[data-notice="whats-new"]').waitFor({ timeout: 30_000 });
      await shoot(running, page, "23-whats-new-first-open");
    } finally {
      await close();
    }
  }
} finally {
  model.close();
}
console.log(`Screens in ${path.relative(process.cwd(), folder)}`);
