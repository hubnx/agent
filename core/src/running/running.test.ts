// The running hubnx Agent, end to end, as the command and the app start it: against a stand-in for Telegram's Bot API
// and the app's own channel, with a scripted model and the real sandbox.
// - Step 8's proof (docs/port/telegram.md): the person asks for a reminder on Telegram; setting it up asks with
//   buttons; they tap yes; it's set up; they ask to run it now; the reminder arrives on Telegram.
// - v1 step 1 (docs/decisions/v1-app.md › 6): one conversation across the window and Telegram, a schedule quiet at
//   night, the menu bar's status line, one hubnx Agent per data folder.
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pngWithin } from "../channels/png.ts";
import type { ModelEvent, ModelProvider, ModelRequest, Usage } from "../models/index.ts";
import { checkFolders, startSandbox, stopSandbox } from "../tools/index.ts";
import { appChannel, type AppChannel, type ThreadEntry, type WindowEvent } from "../channels/app/index.ts";
import { cardOutcomeWords, type Channel, type ChannelMaker } from "../channels/channel.ts";
import { scheduleStore, type ScheduleDefinition } from "../schedules/record.ts";
import { parseTiming, type Timing } from "../schedules/timing.ts";
import { standInBotApi } from "../channels/telegram/stand-in.ts";
import { telegramChannelMaker, telegramState } from "../channels/telegram/index.ts";
import { defaultSettings, readSettings, type Settings } from "./settings.ts";
import { startSurehand, type ScheduleSaid } from "./start.ts";
import type { Status } from "./status.ts";

const token = "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabc";
const person = 42;
const usage: Usage = { inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
const call = (id: string, name: string, input: unknown): ModelEvent[] => [{ type: "tool_call", call: { id, name, input } }, { type: "done", stopReason: "tool_calls", usage }];
const reply = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "finished", usage }];

let root: string;
let telegram: Awaited<ReturnType<typeof standInBotApi>>;
let stop: (() => Promise<void>) | null = null;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-running-")));
  telegram = await standInBotApi({ token });
});
afterEach(async () => {
  await stop?.();
  stop = null;
  await telegram.close();
  await rm(root, { recursive: true, force: true });
});

/** A model that plays the script, one reply per call, then says "ok". */
const scripted = (script: ModelEvent[][]): ModelProvider => ({
  displayName: "Scripted",
  async *stream() {
    for (const event of script.shift() ?? reply("ok")) yield event;
  },
});

/**
 * hubnx Agent started on a fresh data folder, with Telegram paired already (as `surehand telegram connect` leaves it)
 * and, when asked, the app's window before it.
 */
async function started(provider: ModelProvider, options: { readonly botToken?: string; readonly window?: boolean; readonly now?: () => Date; readonly answerTimeoutMs?: number; readonly settings?: Partial<Settings>; readonly channelRetryMs?: number; readonly weather?: { readonly appVersion: string; readonly forecastAddress: string | null } } = {}) {
  const dataFolder = join(root, "data");
  await telegramState(dataFolder).setOwner({ userId: person, chatId: person, pairedAt: new Date().toISOString(), botName: "test_surehand_bot" });
  const problems: string[] = [];
  const statuses: Status[] = [];
  const said: ScheduleSaid[] = [];
  const events: WindowEvent[] = [];
  let window: AppChannel | null = null;
  const onProblem = (text: string) => problems.push(text);
  const makers: ChannelMaker[] = [telegramChannelMaker({ dataFolder, token: options.botToken ?? token, attachments: { toolsFolder: options.settings?.toolsFolder ?? join(root, "hubnx Agent"), timeZone: "UTC" }, onProblem, base: telegram.base })];
  if (options.window) makers.unshift((answer) => (window = appChannel({ dataFolder, attachments: { toolsFolder: options.settings?.toolsFolder ?? join(root, "hubnx Agent"), timeZone: "UTC" }, onMessage: answer, onEvent: (event) => events.push(event), onProblem })));
  const surehand = await startSurehand({
    dataFolder,
    settings: { ...defaultSettings(), toolsFolder: join(root, "hubnx Agent"), timeZone: "UTC", ...options.settings },
    credential: { kind: "none" },
    channels: makers,
    onProblem,
    onStatus: (status) => statuses.push(status),
    onScheduleSaid: (words) => said.push(words),
    provider,
    ...(options.now ? { now: options.now } : {}),
    ...(options.answerTimeoutMs ? { answerTimeoutMs: options.answerTimeoutMs } : {}),
    ...(options.channelRetryMs ? { channelRetryMs: options.channelRetryMs } : {}),
    ...(options.weather ? { weather: options.weather } : {}),
  });
  stop = () => surehand.stop();
  return { surehand, dataFolder, problems, statuses, said, events, window: window as AppChannel | null };
}

const sessionLog = (dataFolder: string, conversation = 1) => readFile(join(dataFolder, "sessions", `main-${conversation}.jsonl`), "utf8");
const cardShown = () => telegram.sent.find((message) => message.buttons !== null);
const sentText = (text: string) => telegram.sent.some((message) => message.text.includes(text));
/** What Telegram's cards were edited to say, in order. */
const edits = () => telegram.calls.filter((call) => call.method === "editMessageText").map((call) => String(call.body["text"]));
/** The window's latest copy of its last card. */
const windowCard = (events: readonly WindowEvent[]) => shown(events).filter((entry): entry is Extract<ThreadEntry, { kind: "card" }> => entry.kind === "card").at(-1);
const waterEveryHour = call("c1", "set_schedule", { name: "Water", timing: { kind: "every", minutes: 60 }, action: { kind: "tell", text: "Water the plants" } });
const shown = (events: readonly WindowEvent[]) => events.flatMap((event) => (event.type === "entry" ? [event.entry] : []));
const said = (entries: readonly ThreadEntry[]) => entries.flatMap((entry) => (entry.kind === "message" ? [`${entry.by}${entry.via ? ` on ${entry.via}` : ""}: ${entry.text}`] : []));

const until = async (condition: () => boolean, ms = 10_000) => {
  for (const started = Date.now(); !condition() && Date.now() - started < ms; ) await new Promise((resolve) => setTimeout(resolve, 25));
  expect(condition()).toBe(true);
};

describe.runIf(process.platform === "darwin")("hubnx Agent, running", () => {
  it("sets up a reminder from Telegram, asking with buttons, and delivers it there", async () => {
    const { problems } = await started(scripted([waterEveryHour, reply("Set up: I'll remind you every hour."), call("c2", "run_schedule", { schedule: "Water" }), reply("Running it now.")]));

    telegram.message(person, "Remind me to water the plants every hour");
    // Setting up a schedule always asks, as one sentence, with buttons.
    await until(() => cardShown() !== undefined);
    const card = cardShown()!;
    expect(card.text).toContain("Set up a schedule: “Water the plants”, every hour");
    expect(card.text).toContain("No cost: it doesn't use the AI · Runs while this computer is on and awake");
    const yes = (card.buttons as { text: string; callback_data: string }[][])[0]![0]!;
    expect(yes.text).toBe("Set it up");
    telegram.tap(person, person, card.messageId, yes.callback_data);
    await until(() => sentText("I'll remind you every hour"));
    // The reply's receipt, from the log, as one line under it (v1-app.md › 8, v1-screens.md › Step 3).
    const replied = telegram.sent.find((message) => message.text.includes("I'll remind you every hour"))!;
    expect(replied.text.split("\n").at(-1)).toBe("✓ Did: set up the schedule “Water” · Ran on this computer · $0");
    // The card says where its step came from, and when it's due.
    expect(card.text).toContain("You asked at");
    expect(card.text).toContain("“Remind me to water the plants every hour”");
    expect(card.text).toMatch(/No answer by \d{1,2}:\d{2} (AM|PM) means no/);

    telegram.message(person, "Run it now");
    await until(() => telegram.sent.some((message) => message.text === "Water the plants"));
    expect(problems).toEqual([]);
    // Shown on one channel only, so it never says where it was answered (3a's review).
    expect(edits().some((text) => text.includes("answered"))).toBe(false);
  }, 60_000);

  // The Telegram review (2026-11-13): each test names the finding it guards.
  it("closing while a card waits ends the turn, says so, and never records the person's no (finding 2)", async () => {
    const { surehand, dataFolder } = await started(scripted([waterEveryHour]));
    telegram.message(person, "Remind me to water the plants every hour");
    await until(() => cardShown() !== undefined);
    await surehand.stop();
    stop = null;
    expect(sentText("hubnx Agent was closed while working on that")).toBe(true);
    // The card says why it ended: hubnx Agent closed, not "no longer needed" (step 1's review, finding 9).
    expect(telegram.calls.some((call) => call.method === "editMessageText" && String(call.body["text"]).includes("hubnx Agent was closed before you answered"))).toBe(true);
    const log = await sessionLog(dataFolder);
    expect(log).toContain('"turn_interrupted"');
    expect(log).not.toContain('"answer":"no"');
    // Answered (with the closing notice), so it isn't handled again at the next start.
    expect(await telegramState(dataFolder).unhandled()).toEqual([]);
  }, 60_000);

  it("/new stops the turn under way and starts the next conversation; /stop then says nothing was running (finding 5)", async () => {
    const { dataFolder } = await started(scripted([waterEveryHour]));
    telegram.message(person, "Remind me to water the plants every hour");
    await until(() => cardShown() !== undefined);
    telegram.message(person, "/new");
    await until(() => sentText("Fresh start. hubnx Agent still remembers you."));
    expect((await readSettings(dataFolder))?.conversation).toBe(2);
    expect(await sessionLog(dataFolder, 1)).not.toContain('"answer":"no"');
    telegram.message(person, "/stop");
    await until(() => sentText("Nothing was running."));
  }, 60_000);

  it("a start Telegram refuses says why in plain words and leaves nothing running (finding 7)", async () => {
    await expect(started(scripted([]), { botToken: "654321:ZYXWVUTSRQPONMLKJIHGFEDCBAzyx" })).rejects.toThrow("Telegram refused the bot's token");
    // The sandbox was stopped: it starts again for other folders (a running one would refuse them).
    const elsewhere = await checkFolders({ data: join(root, "other-data"), tools: join(root, "other-tools") });
    expect((await startSandbox(elsewhere)).kind).toBe("ready");
    await stopSandbox();
    // And the data folder was let go: hubnx Agent starts on it again.
    await started(scripted([]));
  }, 60_000);

  it("keeps one conversation across the window and Telegram: each reply where it was asked, all of it in the window", async () => {
    const { events, window, dataFolder } = await started(scripted([reply("Hello from the window."), reply("Hello on Telegram.")]), { window: true });
    await window!.say("Hi, window here");
    expect(telegram.sent).toEqual([]);
    telegram.message(person, "Hi, phone here");
    await until(() => sentText("Hello on Telegram."));
    await until(() => said(shown(events)).length === 4);
    expect(said(shown(events))).toEqual(["person: Hi, window here", "surehand: Hello from the window.", "person on Telegram: Hi, phone here", "surehand on Telegram: Hello on Telegram."]);
    // One session: both messages are in main-1's log.
    const log = await sessionLog(dataFolder);
    expect(log).toContain("Hi, window here");
    expect(log).toContain("Hi, phone here");
    // A window opened later reads the same thread.
    expect(said(await window!.thread())).toEqual(said(shown(events)));
  }, 60_000);

  it("takes a picture sent from the window to an AI that sees pictures, saves it in the files folder, and answers in the window (docs/decisions/0.3-features.md › 1)", async () => {
    const requests: ModelRequest["messages"][] = [];
    const provider: ModelProvider = {
      displayName: "Scripted",
      async *stream(request) {
        requests.push(structuredClone(request.messages));
        for (const event of reply("It's a receipt.")) yield event;
      },
    };
    const { events, window } = await started(provider, { window: true, settings: { route: "anthropic", model: "claude-haiku-5-5" } });
    const png = pngWithin({ width: 1, height: 1, rgba: Uint8Array.from([1, 2, 3, 255]) }, 2048).bytes;
    await window!.say("What is this?", [{ name: "receipt.png", mediaType: "image/png", bytes: png }]);
    const sent = requests[0]!.at(-1)!;
    expect(sent.role === "user" && sent.content.map((part) => part.type)).toEqual(["text", "text", "text", "image"]);
    expect(said(shown(events)).at(-1)).toBe("surehand: It's a receipt.");
    const [day] = await readdir(join(root, "hubnx Agent", "From chats"));
    expect(await readFile(join(root, "hubnx Agent", "From chats", day!, "receipt.png"))).toEqual(Buffer.from(png));
  }, 60_000);

  it("takes a photo from Telegram to an AI that sees pictures and keeps it; a download that fails leaves the bot's token and file address in no log, thread, receipt, memory file, message, error or request (docs/decisions/0.3-features.md › 1)", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...lines: unknown[]) => void logged.push(lines.join(" ")));
    try {
      const requests: ModelRequest["messages"][] = [];
      const provider: ModelProvider = {
        displayName: "Scripted",
        async *stream(request) {
          requests.push(structuredClone(request.messages));
          for (const event of reply("It's a receipt.")) yield event;
        },
      };
      const { events, problems, dataFolder } = await started(provider, { window: true, settings: { route: "anthropic", model: "claude-haiku-5-5" } });
      const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 60 }, () => 7)]);
      const photo = { width: 1280, height: 960, bytes: jpeg };
      telegram.photo(person, [photo], { caption: "What is this?" });
      await until(() => sentText("It's a receipt."));
      const picture = requests[0]!.at(-1)!;
      expect(picture.role === "user" && picture.content.map((part) => part.type)).toEqual(["text", "text", "text", "image"]);
      const [day] = await readdir(join(root, "hubnx Agent", "From chats"));
      expect((await readdir(join(root, "hubnx Agent", "From chats", day!))).length).toBe(1);
      // A second photo whose download fails: the person is told, its caption still answered.
      telegram.failNextDownload(500);
      telegram.photo(person, [photo], { caption: "And this one?" });
      await until(() => requests.length === 2 && telegram.sent.filter((message) => message.text.includes("It's a receipt.")).length === 2);
      expect(sentText("couldn't be downloaded: try sending it again.")).toBe(true);
      expect(logged).toContain("surehand_telegram_download_failed: downloadFile server");
      // Every place anything is recorded or shown: the files under the data folder (log, thread, memory, inbox, outbox) and the files folder,
      // what Telegram was sent, what the window showed, the problems, the errors logged and what the model was given.
      const found: string[] = [];
      for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const path = join(entry.parentPath, entry.name);
        const bytes = await readFile(path);
        if (bytes.includes(token) || bytes.includes("/file/bot")) found.push(path);
      }
      expect(found).toEqual([]);
      expect((await readdir(join(dataFolder, "sessions"))).some((name) => name.startsWith("main-"))).toBe(true);
      const shownElsewhere = JSON.stringify([telegram.sent, events, problems, logged, requests]);
      expect(shownElsewhere).not.toContain(token);
      expect(shownElsewhere).not.toContain("/file/bot");
      // The address with the token did reach the one place it belongs: Telegram's file server.
      expect(telegram.downloads.map((download) => download.address)).toEqual([`/file/bot${token}/photos/file_1.jpg`, `/file/bot${token}/photos/file_2.jpg`]);
    } finally {
      spy.mockRestore();
    }
  }, 60_000);

  it("asks the window's card in the window, and quietly on Telegram too; an answer in the window ends both; the menu bar's line says what's going on", async () => {
    const { events, window, statuses } = await started(scripted([waterEveryHour, reply("Set up.")]), { window: true });
    const answered = window!.say("Remind me to water the plants every hour");
    await until(() => shown(events).some((entry) => entry.kind === "card" && entry.ended === null));
    // A card answered on either (v1-step3.md › 3a): on the phone without a sound, since the person is at the window.
    await until(() => telegram.sent.some((sent) => JSON.stringify(sent.buttons ?? "").includes("a1:")));
    expect(telegram.sent.find((sent) => JSON.stringify(sent.buttons ?? "").includes("a1:"))).toMatchObject({ silent: true });
    const card = shown(events).find((entry) => entry.kind === "card")!;
    expect(window!.answer(card.id, "yes_always")).toBe(false); // Not offered for setting up a schedule.
    expect(window!.answer(card.id, "yes_once")).toBe(true);
    expect(window!.answer(card.id, "no")).toBe(false); // The first answer wins.
    await answered;
    expect(said(shown(events)).at(-1)).toBe("surehand: Set up.");
    // Telegram's copy ended with the window's answer, its buttons gone, and both copies say where it was answered
    // (3a's review: a trust signal when someone else could answer).
    await until(() => edits().some((text) => text.includes("Set up · ")));
    expect(edits().at(-1)).toMatch(/Set up · \d{1,2}:\d{2} (AM|PM) · answered in the app$/);
    expect(windowCard(events)).toMatchObject({ answeredOn: "the app", ended: { kind: "done" } });
    expect(statuses).toEqual([{ kind: "working", task: "Remind me to water the plants…" }, { kind: "waiting", cards: 1, alsoWorking: false }, { kind: "working", task: "Remind me to water the plants…" }, { kind: "idle" }]);
  }, 60_000);

  it("says on both copies a card was answered on Telegram, when the window showed it too (3a's review)", async () => {
    const { events } = await started(scripted([waterEveryHour, reply("Set up.")]), { window: true });
    telegram.message(person, "Remind me to water the plants every hour");
    await until(() => cardShown() !== undefined && windowCard(events)?.ended === null);
    const card = cardShown()!;
    telegram.tap(person, person, card.messageId, (card.buttons as { callback_data: string }[][])[0]![0]!.callback_data);
    await until(() => sentText("Set up."));
    await until(() => windowCard(events)?.ended?.kind === "done");
    const settled = windowCard(events)!;
    expect(cardOutcomeWords(settled.card, settled.ended!, settled.answeredOn ?? null)).toMatch(/^Set up · \d{1,2}:\d{2} (AM|PM) · answered on Telegram$/);
    await until(() => edits().some((text) => text.includes("Set up · ")));
    expect(edits().at(-1)).toMatch(/answered on Telegram$/);
  }, 60_000);

  it("a Telegram copy still being sent when the window answers ends with that answer, never as withdrawn (3a's review)", async () => {
    // Telegram asks the card's sending to wait a second: the window's answer comes first.
    telegram.failNext("sendMessage", 429, { retryAfter: 1 });
    const { events, window } = await started(scripted([waterEveryHour, reply("Set up.")]), { window: true });
    const answered = window!.say("Remind me to water the plants every hour");
    await until(() => windowCard(events)?.ended === null);
    expect(window!.answer(windowCard(events)!.id, "yes_once")).toBe(true);
    await answered;
    await until(() => edits().some((text) => text.includes("Set up · ")), 5_000);
    expect(edits().some((text) => text.includes("stopped before you answered"))).toBe(false);
    expect(edits().at(-1)).toMatch(/answered in the app$/);
  }, 60_000);

  it("at the month's cap, asks to finish just this task, up to $1 more; a yes finishes it and the card says so (v1-screens.md › Step 3)", async () => {
    // Claude Haiku 5.5's worst case for one reply is about $0.008: past a cap of half a cent.
    const { events, window } = await started(scripted([reply("Done.")]), { window: true, settings: { route: "anthropic", model: "claude-haiku-5-5", monthlyCapUsd: 0.005 } });
    const answered = window!.say("Hi");
    await until(() => windowCard(events)?.ended === null);
    const card = windowCard(events)!;
    expect(card.card).toMatchObject({ summary: "This step would go over your monthly cap of $0.01", yes: "Finish just this task, up to $1 more", no: "Stop here" });
    // When the cap resets, as a date (v1-step3.md › 3b: spending), and a link to the setting.
    expect(card.card.facts).toEqual(["$0.00 spent this month", expect.stringMatching(/^Resets on 1 [A-Z][a-z]+$/), "After this task, your cap holds again"]);
    expect(card.card.changeSetting).toBe("monthly_cap");
    await until(() => telegram.sent.some((sent) => sent.text.includes("would go over your monthly cap")));
    expect(telegram.sent.find((sent) => sent.text.includes("would go over your monthly cap"))!.text).toContain("The cap can be changed in hubnx Agent's Settings on your computer.");
    expect(window!.answer(card.id, "yes_once")).toBe(true);
    await answered;
    expect(said(shown(events)).at(-1)).toBe("surehand: Done.");
    await until(() => windowCard(events)?.ended?.kind === "done");
    expect(cardOutcomeWords(card.card, windowCard(events)!.ended!)).toMatch(/^Allowed up to \$1 more for this task · /);
  }, 60_000);

  it("says on a card what the AI's next step could cost when that's over a tenth of what's left this month", async () => {
    // A worst case near 1¢ a reply, against a 5¢ cap: worth saying.
    const { events, window } = await started(scripted([waterEveryHour, reply("Set up.")]), { window: true, settings: { route: "anthropic", model: "claude-haiku-5-5", monthlyCapUsd: 0.05 } });
    void window!.say("Remind me to water the plants every hour");
    await until(() => windowCard(events)?.ended === null);
    expect(windowCard(events)!.card.facts.at(-1)).toMatch(/^The AI's next step could cost up to \d+¢, of the \d+¢ left this month$/);
    window!.answer(windowCard(events)!.id, "no");
  }, 60_000);

  it("with the app's version, has the weather: MET asked with its User-Agent at the check's stand-in, no card, its credit under each answer that used it, by code; without it, no weather tool", async () => {
    const asked: { url: string; userAgent: string | undefined; headers: string[] }[] = [];
    const met = createServer((request, response) => {
      asked.push({ url: request.url ?? "", userAgent: request.headers["user-agent"], headers: Object.keys(request.headers) });
      const hours = Array.from({ length: 48 }, (_, index) => ({ time: new Date(Date.now() + (index - 12) * 3_600_000).toISOString(), data: { instant: { details: { air_temperature: 9 + (index % 5), wind_speed: 3 } }, next_1_hours: { summary: { symbol_code: "cloudy" }, details: { precipitation_amount: 0 } } } }));
      response.writeHead(200, { "content-type": "application/json", expires: new Date(Date.now() + 1_800_000).toUTCString() });
      response.end(JSON.stringify({ properties: { timeseries: hours } }));
    });
    await new Promise<void>((resolve) => met.listen(0, "127.0.0.1", resolve));
    const forecastAddress = `http://127.0.0.1:${(met.address() as AddressInfo).port}/forecast`;
    try {
      const offered: string[][] = [];
      const prompts: string[] = [];
      // The first reply leaves out MET's credit, the second writes it: code adds it to the first only (agent/credits.ts).
      const script = [call("w1", "weather", { place: "Porto" }), reply("Cloudy in Porto today."), call("w2", "weather", { place: "Porto", day: "tomorrow" }), reply("Cloudy tomorrow too. Data from MET Norway (CC BY 4.0)."), call("w3", "weather", { place: "Xyzzyville" }), reply("I couldn't find Xyzzyville.")];
      const listening: ModelProvider = {
        displayName: "Scripted",
        async *stream(request) {
          offered.push(request.tools.map((tool) => tool.name));
          prompts.push(request.system);
          for (const event of script.shift() ?? reply("ok")) yield event;
        },
      };
      const { events, window } = await started(listening, { window: true, weather: { appVersion: "0.1.0", forecastAddress } });
      await window!.say("What's the weather in Porto today?");
      expect(offered[0]).toContain("weather");
      expect(prompts[0]).toContain("For the weather, use the weather tool, and end your answer with the line crediting MET Norway");
      // Only the app, its version and a contact: never the person (MET's terms; v1-step2.md › 2c).
      expect(asked).toHaveLength(1);
      expect(asked[0]!.userAgent).toBe("hubnx Agent/0.1.0 (+https://github.com/hubnx/agent; agent@hubnx.com)");
      expect(asked[0]!.url).toBe("/forecast?lat=41.1485&lon=-8.6110");
      expect(asked[0]!.headers.some((name) => ["cookie", "authorization"].includes(name))).toBe(false);
      // It only looks: no card.
      expect(shown(events).some((entry) => entry.kind === "card")).toBe(false);
      // MET's credit under the answer that used its data, though the model left it out (CC BY 4.0).
      const answers = () => shown(events).flatMap((entry) => (entry.kind === "message" && entry.by !== "person" ? [entry.text] : []));
      expect(answers().at(-1)).toBe("Cloudy in Porto today.\n\nData from MET Norway (CC BY 4.0)");
      await window!.say("And tomorrow?");
      expect(answers().at(-1)).toBe("Cloudy tomorrow too. Data from MET Norway (CC BY 4.0).");
      // A lookup that failed used no data of MET's: nothing to credit.
      await window!.say("And in Xyzzyville?");
      expect(answers().at(-1)).toBe("I couldn't find Xyzzyville.");
      await stop?.();
      stop = null;

      const without: string[][] = [];
      await started({ displayName: "Scripted", async *stream(request) { without.push(request.tools.map((tool) => tool.name)); yield* reply("ok"); } }, { window: true }).then(({ window: second }) => second!.say("What's the weather?"));
      expect(without[0]).not.toContain("weather");
    } finally {
      met.close();
    }
  }, 60_000);

  it("settles the window's card with what came of it, and puts a receipt under the reply; a turn that only looked has none", async () => {
    const { events, window } = await started(scripted([waterEveryHour, reply("Set up."), call("c2", "list_files", {}), reply("Your folder is empty.")]), { window: true });
    const answered = window!.say("Remind me to water the plants every hour");
    await until(() => shown(events).some((entry) => entry.kind === "card" && entry.ended === null));
    const card = shown(events).find((entry) => entry.kind === "card")!;
    expect(card).toMatchObject({ card: { callId: "c1", source: { kind: "person", words: "Remind me to water the plants every hour" }, done: "Set up", notDone: "Not set up" } });
    window!.answer(card.id, "yes_once");
    await answered;
    const ends = shown(events).flatMap((entry) => (entry.kind === "card" && entry.id === card.id && entry.ended ? [entry.ended.kind] : []));
    expect(ends).toEqual(["running", "done"]);
    const setUp = shown(events).find((entry) => entry.kind === "message" && entry.text === "Set up.");
    expect(setUp).toMatchObject({ receipt: { lines: [{ kind: "done", what: "Set up the schedule “Water”" }], cost: "Ran on this computer · $0" } });

    await window!.say("What's in my folder?");
    const looked = shown(events).find((entry) => entry.kind === "message" && entry.text === "Your folder is empty.");
    expect(looked).toBeDefined();
    expect(looked && "receipt" in looked).toBe(false);
  }, 60_000);

  it("shows the window the reply as it's written, then the finished reply in its place, never kept (0.1.1)", async () => {
    const slow: ModelProvider = {
      displayName: "Scripted",
      async *stream() {
        yield { type: "text", delta: "The price is $129." };
        await new Promise((resolve) => setTimeout(resolve, 250));
        yield { type: "text", delta: " Nothing changed." };
        await new Promise((resolve) => setTimeout(resolve, 250));
        yield { type: "done", stopReason: "finished", usage };
      },
    };
    const { events, window } = await started(slow, { window: true });
    await window!.say("What's the kettle's price?");
    const drafts = events.flatMap((event) => (event.type === "draft" ? [event.text] : []));
    expect(drafts).toEqual(["The price is $129.", "The price is $129. Nothing changed.", null]);
    // The draft ends before the finished reply comes, so the reply is never shown twice.
    const lastDraft = events.findLastIndex((event) => event.type === "draft");
    const reply = events.findIndex((event) => event.type === "entry" && event.entry.kind === "message" && event.entry.by === "surehand");
    expect(lastDraft).toBeLessThan(reply);
    expect(said(shown(events))).toEqual(["person: What's the kettle's price?", "surehand: The price is $129. Nothing changed."]);
  }, 60_000);

  it("Stop (the menu bar's and the window's) ends the work under way, withdrawing its card, and says when nothing was running", async () => {
    const { surehand, events, window, statuses } = await started(scripted([waterEveryHour]), { window: true });
    const answered = window!.say("Remind me to water the plants every hour");
    await until(() => shown(events).some((entry) => entry.kind === "card" && entry.ended === null));
    expect(surehand.stopWork()).toBe(true);
    await answered;
    expect(shown(events).filter((entry) => entry.kind === "card").at(-1)).toMatchObject({ ended: { kind: "withdrawn" } });
    expect(statuses.at(-1)).toEqual({ kind: "idle" });
    expect(surehand.stopWork()).toBe(false);
  }, 60_000);

  it("sends a schedule's message to Telegram silently at night, but a reply to the person still buzzes", async () => {
    const night = () => new Date("2026-11-14T03:00:00Z");
    const { said } = await started(scripted([waterEveryHour, reply("Set up."), call("c2", "run_schedule", { schedule: "Water" }), reply("Running it now.")]), { now: night });
    telegram.message(person, "Remind me to water the plants every hour");
    await until(() => cardShown() !== undefined);
    const card = cardShown()!;
    telegram.tap(person, person, card.messageId, (card.buttons as { callback_data: string }[][])[0]![0]!.callback_data);
    await until(() => sentText("Set up."));
    telegram.message(person, "Run it now");
    await until(() => telegram.sent.some((message) => message.text === "Water the plants"));
    expect(telegram.sent.find((message) => message.text === "Water the plants")?.silent).toBe(true);
    expect(telegram.sent.find((message) => message.text.includes("Set up."))?.silent).toBe(false);
    expect(card.silent).toBe(false);
    // The app's notice for it, on this computer: without a sound too, and only for the schedule's words.
    expect(said).toEqual([{ schedule: "Water", text: "Water the plants", silent: true }]);
  }, 60_000);

  it("gives a reminder its sound at the hour the person chose for it, though it's night (0.3.1)", async () => {
    // Quiet hours go by the given clock, 3 in the morning; the reminder was set for the very minute it is now.
    const night = () => new Date("2026-11-14T03:00:00Z");
    const definition: ScheduleDefinition = { id: "pills", name: "Pills", timing: parseTiming({ kind: "daily", times: [new Date().toISOString().slice(11, 16)] }) as Timing, zone: "UTC", check: { kind: "always" }, action: { kind: "tell", text: "Take your pills" }, monthlyLimitUsd: 1, setUpAt: new Date(Date.now() - 3_600_000).toISOString() };
    await mkdir(join(root, "data"), { recursive: true });
    await scheduleStore(join(root, "data")).change(definition.id, () => ({ add: [{ type: "defined", at: definition.setUpAt, definition }], result: null }));
    const { said } = await started(scripted([]), { now: night });
    await until(() => sentText("Take your pills"));
    expect(telegram.sent.find((message) => message.text === "Take your pills")?.silent).toBe(false);
    expect(said).toEqual([{ schedule: "Pills", text: "Take your pills", silent: false }]);
  }, 60_000);

  // Step 1's fresh review (2026-11-14; v1-app.md › Step 1's review): each test names the finding it guards.
  it("refuses a start whose channel fails, even with a reminder overdue from a night off, instead of hanging (finding 2)", async () => {
    const dataFolder = join(root, "data");
    const setUpAt = new Date(Date.now() - 61 * 60_000).toISOString();
    const definition: ScheduleDefinition = { id: "water", name: "Water", timing: parseTiming({ kind: "every", minutes: 60 }) as Timing, zone: "UTC", check: { kind: "always" }, action: { kind: "tell", text: "Water the plants" }, monthlyLimitUsd: 1, setUpAt };
    await mkdir(dataFolder, { recursive: true });
    await scheduleStore(dataFolder).change(definition.id, () => ({ add: [{ type: "defined", at: setUpAt, definition }], result: null }));
    const refusing: Channel = {
      name: "Telegram",
      start: () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error("Telegram refused the bot's token")), 300)),
      stop: async () => undefined,
      closing: () => undefined,
      tell: async () => undefined,
      askPerson: async () => "no",
      lateBy: () => null,
    };
    const starting = startSurehand({ dataFolder, settings: { ...defaultSettings(), toolsFolder: join(root, "hubnx Agent"), timeZone: "UTC" }, credential: { kind: "none" }, channels: [() => refusing], onProblem: () => undefined, provider: scripted([]) });
    await expect(Promise.race([starting, new Promise((_resolve, reject) => setTimeout(() => reject(new Error("still starting after 15 s")), 15_000))])).rejects.toThrow("Telegram refused the bot's token");
  }, 60_000);

  it("answers every message of a forwarded burst, each in a turn of its own (finding 3)", async () => {
    const { dataFolder } = await started(scripted([reply("First noted."), reply("Second noted."), reply("Third noted.")]));
    const forwarded = { forward_origin: { type: "user", sender_user: { id: 7, first_name: "Ann" } } };
    for (const words of ["Forwarded one", "Forwarded two", "Forwarded three"]) telegram.message(person, words, forwarded);
    await until(() => sentText("Third noted."), 20_000);
    const log = await sessionLog(dataFolder);
    for (const words of ["Forwarded one", "Forwarded two", "Forwarded three"]) expect(log).toContain(words);
  }, 60_000);

  it("says a turn that failed with an error, and keeps running (finding 4: an unhandled rejection ended the process)", async () => {
    const dataFolder = join(root, "data");
    // The conversation's log can't be read: a folder where its file belongs.
    await mkdir(join(dataFolder, "sessions", "main-1.jsonl"), { recursive: true });
    const { problems } = await started(scripted([reply("never")]));
    telegram.message(person, "Hello");
    await until(() => problems.some((problem) => problem.includes("couldn't be handled")));
    // Still running: the next message is taken in (Vitest fails the run on an unhandled rejection).
    telegram.message(person, "Still there?");
    await until(() => problems.filter((problem) => problem.includes("couldn't be handled")).length === 2);
  }, 60_000);

  it('never takes a "yes" typed on Telegram for an answer to a card waiting in the window (finding 11)', async () => {
    const { events, window } = await started(scripted([waterEveryHour, reply("Set up.")]), { window: true });
    const answered = window!.say("Remind me to water the plants every hour");
    await until(() => shown(events).some((entry) => entry.kind === "card" && entry.ended === null));
    telegram.message(person, "yes");
    await until(() => sentText("Please use the buttons on the card above to answer it."));
    expect(shown(events).filter((entry) => entry.kind === "card").at(-1)).toMatchObject({ ended: null });
    window!.answer(shown(events).find((entry) => entry.kind === "card")!.id, "no");
    await answered;
  }, 60_000);

  it("asks again about a card that got no answer: a fresh card for the same call, settled with what came of it", async () => {
    const { surehand, events, window } = await started(scripted([waterEveryHour, reply("Nobody answered, so it isn't set up.")]), { window: true, answerTimeoutMs: 300 });
    await window!.say("Remind me to water the plants every hour");
    const first = shown(events).filter((entry) => entry.kind === "card").at(-1)!;
    expect(first).toMatchObject({ card: { callId: "c1" }, ended: { kind: "no_answer" } });
    const asking = surehand.askAgain(window!, "c1");
    await until(() => shown(events).some((entry) => entry.kind === "card" && entry.card.callId === "c1~1" && entry.ended === null));
    window!.answer(shown(events).find((entry) => entry.kind === "card" && entry.card.callId === "c1~1")!.id, "yes_once");
    await asking;
    expect(shown(events).filter((entry) => entry.kind === "card" && entry.card.callId === "c1~1").at(-1)).toMatchObject({ ended: { kind: "done" } });
    // Asked again once and answered: never again, which could do it twice.
    await surehand.askAgain(window!, "c1");
    expect(said(shown(events)).at(-1)).toBe("surehand: That was asked again already, and answered.");
  }, 60_000);

  it("asks again from Telegram: its card that got no answer carries Ask me again, and a tap brings a fresh card there", async () => {
    await started(scripted([waterEveryHour, reply("Nobody answered, so it isn't set up.")]), { answerTimeoutMs: 300 });
    telegram.message(person, "Remind me to water the plants every hour");
    const again = () => telegram.calls.find((call) => call.method === "editMessageText" && JSON.stringify(call.body["reply_markup"] ?? "").includes("g1:"));
    await until(() => again() !== undefined);
    const button = (again()!.body["reply_markup"] as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!;
    const cards = telegram.sent.filter((sent) => JSON.stringify(sent.buttons ?? "").includes("a1:")).length;
    telegram.tap(person, person, cardShown()!.messageId, button.callback_data);
    await until(() => telegram.sent.filter((sent) => JSON.stringify(sent.buttons ?? "").includes("a1:")).length === cards + 1);
    expect(telegram.sent.filter((sent) => JSON.stringify(sent.buttons ?? "").includes("a1:")).at(-1)!.text).toContain("Set up a schedule");
  }, 60_000);

  it("gives the person's chosen name to Telegram's bot, and its way of talking to SOUL.md (v1-step3.md › 3b)", async () => {
    const { surehand, dataFolder } = await started(scripted([]));
    expect(telegram.calls.some((call) => call.method === "setMyName")).toBe(false);
    expect(await surehand.changeAssistant({ name: "Jarvis", picture: { kind: "drawn", id: "sun" }, tone: "plain" }, { replaceEdited: false })).toEqual({ kind: "done" });
    expect(telegram.calls.find((call) => call.method === "setMyName")?.body).toEqual({ name: "Jarvis" });
    expect(surehand.settings().assistant.name).toBe("Jarvis");
    expect((await readSettings(dataFolder))?.assistant.name).toBe("Jarvis");
    expect(await readFile(join(dataFolder, "memory", "SOUL.md"), "utf8")).toContain("Your name is Jarvis.");
    expect(await surehand.toneState()).toBe("as_set");
  }, 60_000);

  it("keeps the window working when Telegram can't start, says so, and lets Telegram join once it can (step 3's review, app 1)", async () => {
    // Telegram is down at start (offline at login, say): its first getMe fails.
    telegram.failNext("getMe", 502);
    const { events, window, problems } = await started(scripted([reply("Hello from the window."), reply("Hello on Telegram.")]), { window: true, channelRetryMs: 200 });
    expect(problems.some((problem) => problem.startsWith("Telegram couldn't start:") && problem.includes("hubnx Agent works on without it"))).toBe(true);
    await window!.say("Hi");
    expect(said(shown(events)).at(-1)).toBe("surehand: Hello from the window.");
    // Tried again, it joins: a message on Telegram is answered there.
    await until(() => telegram.calls.filter((call) => call.method === "getUpdates").length > 0);
    telegram.message(person, "Hi from the phone");
    await until(() => sentText("Hello on Telegram."));
  }, 60_000);

  it("makes quick assistant changes one after another, so SOUL.md and the settings agree (step 3's review, app 2)", async () => {
    const { surehand, dataFolder } = await started(scripted([]));
    const named = { name: "Jarvis", picture: { kind: "drawn", id: "leaf" }, tone: null } as const;
    const pictured = { name: "Jarvis", picture: { kind: "drawn", id: "sun" }, tone: "warm" } as const;
    await Promise.all([surehand.changeAssistant(named, { replaceEdited: false }), surehand.changeAssistant(pictured, { replaceEdited: false })]);
    expect(surehand.settings().assistant).toEqual(pictured);
    expect(await surehand.toneState()).toBe("as_set");
    expect(await readFile(join(dataFolder, "memory", "SOUL.md"), "utf8")).toContain("Be warm and friendly");
  }, 60_000);

  it("runs one hubnx Agent per data folder: a second start is refused while the first runs", async () => {
    const { dataFolder } = await started(scripted([]));
    await expect(startSurehand({ dataFolder, settings: { ...defaultSettings(), toolsFolder: join(root, "hubnx Agent") }, credential: { kind: "none" }, channels: [], onProblem: () => undefined, provider: scripted([]) })).rejects.toThrow("hubnx Agent is already running on this computer");
  }, 60_000);
});
