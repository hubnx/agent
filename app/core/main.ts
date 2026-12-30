// hubnx Agent's core in a process of its own beside the window (docs/decisions/v1-app.md › 1): the main process starts
// it as a utilityProcess, so a long turn never freezes the window and the window never holds a key. It runs the one
// hubnx Agent with the window as its channel, answers the window over the port the main process hands it, and tells
// the main process what the menu bar shows.

import { checkCalendar, type CalendarSetting } from "@surehand/core/calendar";
import { connectEmail, type EmailAccount, type EmailProvider, emailProviders, isEmailProviderId, isMicrosoftAddress, MailError, providerNames, type StandInServers } from "@surehand/core/email";
import { openClawName } from "@surehand/core/imports";
import type { MessagePortMain } from "electron";
import { appChannel, type AppChannel, type WindowEvent } from "@surehand/core/channels/app";
import { connectDiscord, disconnectDiscord, discordApi, discordChannelMaker, discordInviteLink, discordState, looksLikeDiscordToken } from "@surehand/core/channels/discord";
import { telegramApi, telegramChannelMaker, telegramProblem, telegramState } from "@surehand/core/channels/telegram";
import { homedir, totalmem } from "node:os";
import { applyImport, hermesPersona, importFolder, importsFolder, importSources, keptToSearch, keyNote, removeKept, memoryQuestion, outcomesView, placeShown, previewView, readPlan, savePlan, secretNameOfKey, sourceTitles, undoImport, type ImportPlan, type KeyFound, type SourceName } from "@surehand/core/imports";
import { changeLine, forgetUndoDays, isMemoryLineFile, memoryChanges, memoryFileTitles, memoryView, personaFits, roomLeft, undoMemoryChange, writePersonaOwn } from "@surehand/core/memory";
import { checkFolders } from "@surehand/core/tools";
import { chatGptUsagePage, credentialNeeded, staysOnThisComputer } from "@surehand/core/models";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { downloadMinutes, firstLocalModel, isAppleSilicon, keyedChoices, knownWithoutGraphicsChip, lmStudioModels, usableLmStudioModels, localModelFor, localModelsFitting, ollamaModels, readLocalSpeeds, slowReplySeconds, slowReplySecondsUnplaced, strongerQuickHere, chatGPTPlanModels, openAIResponsesProvider, openRouterCatalog, planModel, priceOn, pullOllamaModel, reminderCostUsd, routeName, routePayer, startingTier, type ModelRoute, type PlanModel, type TokenPrices } from "@surehand/core/models";
import { calendarDate, calendarDayWords, clockTime, describeWhen, isDateOrder, useClockStyle, useComputerZone, useDateOrder } from "@surehand/core/schedules";
import { copiesWords, credentialFrom, currentSystemZone, defaultDataFolder, notePulledModel, defaultSettings, deleteCopies, findCopies, isQuietHour, isQuietHours, type LiveSettings, readSettings, type RunningSurehand, scheduleModelOf, secretNames, type Settings, signInToChatGPT, startSurehand, type Status, writeSettings } from "@surehand/core/running";
import type { SecretStore } from "@surehand/core/safety";
import { isClockStyle, scheduleActions, type AiChoice, type ScheduleAction, type AiChoices, type KeyedOffer, type DiscordStatus, type TelegramStatus, type TierOffer, type CoreSettings, type CalendarProvider, type CoreState, type FromCore, type ImportKey, type Meter, type ToCore, type ToWindow, type WindowAnswers, type WindowCall, type WindowRequest } from "../src/shared/protocol.ts";
import { words as said } from "../src/shared/words.ts";
import { filesFromWindow } from "../src/shared/window-files.ts";

const dataFolder = process.argv[2] ?? defaultDataFolder();
// How this computer shows the time, from the main process (electron/clock.ts): every time the core words follows it.
const clock = process.argv[3];
if (isClockStyle(clock)) useClockStyle(clock);
// And how its region writes a date: "December 1" or "1 December".
const dateOrder = process.argv[4];
if (isDateOrder(dateOrder)) useDateOrder(dateOrder);
// The app's version, for the User-Agent MET Norway's terms ask for (core/src/places/weather.ts).
const appVersion = process.argv[5] || "unknown";
// A time in the computer's own zone is said without "(Lisbon time)"; another zone's, with it.
useComputerZone(currentSystemZone);
const parent = process.parentPort;
let state: CoreState = { kind: "starting" };
let status: Status = { kind: "idle" };
let surehand: RunningSurehand | null = null;
let settings: Settings | null = null;
let window: AppChannel | null = null;
let port: MessagePortMain | null = null;

const toMain = (message: FromCore) => parent.postMessage(message);

// Keys come from the main process, which alone can decrypt them (electron/key-store.ts).
let nextSecret = 1;
const secretAnswers = new Map<number, { resolve(value: string | null): void; reject(error: Error): void }>();
function askForSecret(op: "get" | "set" | "remove", name: string, value?: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const call = nextSecret++;
    secretAnswers.set(call, { resolve, reject });
    toMain({ type: "secret", call, op, name, ...(value !== undefined ? { value } : {}) });
  });
}
const secrets: SecretStore = {
  get: (name) => askForSecret("get", name),
  set: async (name, value) => void (await askForSecret("set", name, value)),
  delete: async (name) => void (await askForSecret("remove", name)),
};
const toWindow = (message: ToWindow) => port?.postMessage(message);
const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

function setState(next: CoreState): void {
  state = next;
  toMain({ type: "state", state });
  toWindow({ type: "state", state });
}

function problem(text: string): void {
  console.error(`surehand_problem: ${text}`);
  toMain({ type: "problem", text });
  toWindow({ type: "problem", text });
}

function forward(event: WindowEvent): void {
  if (event.type === "draft") return toWindow(event);
  toWindow({ type: "entry", entry: event.entry });
  // The main process lists a waiting card in the menu bar, and notifies about it while the window is closed.
  const entry = event.entry;
  if (entry.kind !== "card") return;
  if (entry.ended !== null) return toMain({ type: "card_ended", cardId: entry.id });
  const until = clockTime(entry.card.answerBy, entry.card.timeZone);
  const quiet = settings !== null && isQuietHour(new Date(), settings.timeZone, settings.quietHours);
  toMain({ type: "card_waiting", card: { cardId: entry.id, summary: entry.card.summary, until, no: entry.card.no }, quiet });
}

async function start(): Promise<void> {
  try {
    const saved = await readSettings(dataFolder);
    // A first run: nothing chosen yet, so nothing starts until the person chooses an AI (v1-step2.md › 2b).
    if (!saved) return setState({ kind: "choose_ai", firstRun: true, reason: null });
    const current = saved;
    settings = current;
    // A kept key this computer can't read (the folder copied from another one): asked for again, never a dead end
    // (step 2's review, app 9).
    const credential = await credentialFrom(current, secrets).catch((error: unknown) => ({ unreadable: words(error) }));
    if ("unreadable" in credential) return setState({ kind: "choose_ai", firstRun: false, reason: said.core.keyUnreadable(routeName(current.route), credential.unreadable) });
    if ("missing" in credential) return setState({ kind: "choose_ai", firstRun: false, reason: credential.missing === "chatgpt_sign_in" ? said.core.signInNeeded : said.core.noKey(routeName(current.route)) });
    const telegramToken = await secrets.get(secretNames.telegramToken).catch(() => null);
    const discordToken = await secrets.get(secretNames.discordToken).catch(() => null);
    // The one ChatGPT session this process uses, for the plan's models too: a second would spend its refresh token
    // (step 2's review, app 3).
    planSession = credential.kind === "chatgpt_sign_in" ? credential.session : null;
    // SUREHAND_OPENAI_BASE: a stand-in's address for the ChatGPT route's model and OpenAI's keyed one, set only by the
    // app's checks (check-sign-in.ts, the screens' paid route), so a check never reaches OpenAI.
    const standIn = process.env["SUREHAND_OPENAI_BASE"];
    const provider = !standIn
      ? undefined
      : credential.kind === "chatgpt_sign_in"
        ? openAIResponsesProvider({ displayName: "ChatGPT plan", payer: "chatgpt_plan", credential: () => credential.session.accessToken(), baseUrl: standIn })
        : current.route === "openai" && credential.kind === "api_key"
          ? openAIResponsesProvider({ displayName: "OpenAI", payer: "api_key", credential: async () => credential.apiKey, baseUrl: standIn })
          : undefined;
    surehand = await startSurehand({
      dataFolder,
      settings: current,
      credential,
      ...(provider ? { provider } : {}),
      // The person's own bot beside the window once one is kept: one conversation on both (v1-step3.md › 3a).
      channels: [(answer) => (window = appChannel({ dataFolder, attachments: { toolsFolder: current.toolsFolder, timeZone: current.timeZone }, onMessage: answer, onEvent: forward, onProblem: problem })), ...(telegramToken ? [telegramChannelMaker({ dataFolder, token: telegramToken, attachments: { toolsFolder: current.toolsFolder, timeZone: current.timeZone }, onProblem: problem, ...(telegramBase() ? { base: telegramBase()! } : {}) })] : []), ...(discordToken ? [discordChannelMaker({ dataFolder, token: discordToken, attachments: { toolsFolder: current.toolsFolder, timeZone: current.timeZone }, onProblem: problem, ...(discordBase() ? { base: discordBase()! } : {}) })] : [])],
      onProblem: problem,
      onScheduleSaid: (said) => toMain({ type: "schedule_said", said }),
      // The mailbox's app password, read from the key store at each mail step, never held in the conversation.
      emailPassword: () => secrets.get(secretNames.emailPassword),
      emailStandIn: emailStandIn(),
      onEmailSignInRefused: () => {
        emailSignInRefused = true;
      },
      calendarSecret: () => secrets.get(secretNames.calendarSecret),
      caldavServer: process.env["SUREHAND_CALDAV_FOR_THIS_RUN"] || null,
      // MET Norway's forecasts; a check's stand-in for them, so no check reaches MET (app-run.ts).
      weather: { appVersion, forecastAddress: process.env["SUREHAND_MET_FOR_THIS_RUN"] || null },
      onStatus: (next) => {
        status = next;
        toMain({ type: "status", status });
        toWindow({ type: "status", status });
        // What a turn spent shows once it's done.
        if (next.kind === "idle") void sendMeter();
      },
    });
    setState({ kind: "running" });
    void sendMeter();
  } catch (error) {
    setState({ kind: "failed", reason: words(error) });
  }
}

/** hubnx Agent's settings for the Settings screen: read even when hubnx Agent couldn't start (the AI may be what to fix). */
async function coreSettings(): Promise<CoreSettings> {
  const current = surehand?.settings() ?? (await readSettings(dataFolder)) ?? { ...defaultSettings(), ...beforeChoosing };
  const spent = surehand ? await surehand.spentThisMonth().catch(() => null) : null;
  return {
    route: current.route,
    aiName: routeName(current.route),
    model: current.model,
    payer: routePayer(current.route),
    monthlyCapUsd: current.monthlyCapUsd,
    spentThisMonthUsd: spent,
    quietHours: current.quietHours,
    toolsFolder: current.toolsFolder,
    timeZone: current.timeZone,
    tiers: await offersFor(current.route),
    scheduleModel: scheduleModelOf(current),
  };
}

// The ChatGPT plan's own models, read once per run with the sign-in (SUREHAND_OPENAI_BASE: the checks' stand-in),
// through the session hubnx Agent runs on when it runs. Null when they can't be read (signed out, offline): Settings
// still opens (step 2's review, app 1).
let planCatalog: readonly PlanModel[] | null = null;
let planSession: ChatGPTSessionOf | null = null;
type ChatGPTSessionOf = Extract<Awaited<ReturnType<typeof credentialFrom>>, { kind: "chatgpt_sign_in" }>["session"];
async function planModels(): Promise<readonly PlanModel[] | null> {
  if (planCatalog) return planCatalog;
  try {
    let session = planSession;
    if (!session) {
      const credential = await credentialFrom({ ...defaultSettings(), route: "chatgpt" }, secrets);
      if (!("kind" in credential) || credential.kind !== "chatgpt_sign_in") return null;
      session = credential.session;
    }
    const standIn = process.env["SUREHAND_OPENAI_BASE"];
    planCatalog = await chatGPTPlanModels(await session.accessToken(), standIn ? { baseUrl: standIn } : {});
    return planCatalog;
  } catch (error) {
    console.error(`surehand_plan_models_unread: ${JSON.stringify(words(error))}`);
    return null;
  }
}

// OpenRouter's catalog, read only when the person asks for "Any model", then kept for the run.
let catalog: readonly TierOffer[] | null = null;
let catalogPrices = new Map<string, TokenPrices>();

/**
 * The catalog's price kept with a model chosen from it, for the cap; null for one OpenRouter's price table already has
 * (its named tiers), whatever another company calls its models (step 2's review, models 3).
 */
const catalogPriceOf = (route: ModelRoute, model: string) => (route === "openrouter" && catalogPrices.has(model) && priceOn("openrouter", model, new Date().toISOString().slice(0, 10)) === undefined ? { model, prices: catalogPrices.get(model)! } : null);
async function openRouterModels(): Promise<readonly TierOffer[]> {
  if (catalog) return catalog;
  const read = await openRouterCatalog();
  if (!read) throw new Error(said.firstRun.anyModelUnread);
  const now = new Date();
  catalogPrices = new Map(read.map((model) => [model.id, model.prices]));
  catalog = read.filter((model) => model.tools).map((model) => ({ model: model.id, name: model.name, offer: { kind: "catalog", reminderUsd: reminderCostUsd("openrouter", model.id, now, model.prices) } }));
  return catalog;
}

/** One of the company's models, or for OpenRouter any model its catalog lists (read only once someone asked for it). */
async function offeredBy(route: ModelRoute, model: string, offers: readonly TierOffer[]): Promise<boolean> {
  if (offers.some((each) => each.model === model)) return true;
  return route === "openrouter" && catalog !== null && catalog.some((each) => each.model === model);
}

// Telegram in the app (v1-step3.md › 3a). SUREHAND_TELEGRAM_BASE: a stand-in Bot API's address, set only by the checks.
const telegramBase = () => process.env["SUREHAND_TELEGRAM_BASE"] ?? null;
// Discord beside it, the same way (0.3 item 3): SUREHAND_DISCORD_BASE is a stand-in's REST address, set only by the checks.
const discordBase = () => process.env["SUREHAND_DISCORD_BASE"] ?? null;
// The bot's @name, read from Telegram once a run: the window asks for the status every two seconds while it pairs.
let telegramBot: string | null = null;
// The same for Discord's bot: its name, and its id, which the invitation to a server needs.
let discordBot: { readonly id: string; readonly name: string } | null = null;

// ---- Email (v1-step5.md › 5a): connecting a mailbox, its status, and where its mail goes.

/** A check run's stand-in mail servers (unpackaged only: check-run.ts strips the setting from a packaged core). */
function emailStandIn(): StandInServers | null {
  const given = process.env["SUREHAND_EMAIL_SERVERS_FOR_THIS_RUN"];
  if (!given) return null;
  const parsed = JSON.parse(given) as StandInServers;
  return parsed.imap && parsed.smtp ? parsed : null;
}

/**
 * Where what hubnx Agent reads goes, said before the first read (v1-step5.md › Decided 3): an AI on this computer
 * keeps it here, unless it's one of Ollama's cloud models (step 5's review, E13); and Telegram carries replies.
 */
async function readsGoTo(settings: Settings, words: { readonly staysHere: string; readonly goesTo: (ai: string) => string; readonly chatsToo: (chats: readonly string[]) => string }): Promise<string> {
  const where = staysOnThisComputer(settings.route, settings.model) ? words.staysHere : words.goesTo(`${settings.model} through ${routeName(settings.route)}${routePayer(settings.route) === "this_computer" ? "'s cloud" : ""}`);
  const chats = await connectedChats();
  return chats.length > 0 ? `${where} ${words.chatsToo(chats)}` : where;
}

/** The chats with a bot kept here: what is said in them passes through their servers, and copies in them stay there. */
async function connectedChats(): Promise<("Telegram" | "Discord")[]> {
  const kept = async (name: string) => (await secrets.get(name).catch(() => null)) !== null;
  return [...((await kept(secretNames.telegramToken)) ? (["Telegram"] as const) : []), ...((await kept(secretNames.discordToken)) ? (["Discord"] as const) : [])];
}

/** Set when the provider turns down the saved app password during a step; cleared by connecting again (E11). */
let emailSignInRefused = false;

async function emailStatus(): Promise<WindowAnswers["email_status"]> {
  const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  const providers = (Object.values(emailProviders) as EmailProvider[]).map((each) => ({ id: each.id, title: each.title, page: each.passwordPage, steps: each.steps, needsFirst: each.needsFirst }));
  const goesTo = await readsGoTo(settings, said.email);
  if (!settings.email) return { kind: "not_connected", goesTo, providers };
  const refused = emailSignInRefused ? { words: said.email.revoked(providerNames(settings.email.provider)), page: emailProviders[settings.email.provider].passwordPage } : null;
  return { kind: "connected", address: settings.email.address, provider: emailProviders[settings.email.provider].title, refused, goesTo, providers };
}

/** Connects the mailbox: both servers' sign-ins checked first, so a refusal changes nothing; then kept and started on. */
async function emailConnect(request: WindowRequest & { method: "email_connect" }): Promise<WindowAnswers["email_connect"]> {
  if (!isEmailProviderId(request.provider) || typeof request.address !== "string" || typeof request.password !== "string") throw new Error(said.email.fillIn);
  const server = (given: unknown) => {
    const each = given as { host?: unknown; port?: unknown; secure?: unknown } | undefined;
    return each && typeof each.host === "string" && each.host.trim() !== "" && Number.isInteger(each.port) ? { host: each.host.trim(), port: each.port as number, secure: each.secure === true } : undefined;
  };
  const imap = server(request.imap);
  const smtp = server(request.smtp);
  // Before any sign-in: Microsoft's addresses can't be connected at all yet, whichever provider was chosen (E15).
  if (isMicrosoftAddress(request.address)) throw new Error(said.email.microsoft);
  let account: EmailAccount;
  try {
    account = await connectEmail({ provider: request.provider, address: request.address, password: request.password, ...(imap ? { imap } : {}), ...(smtp ? { smtp } : {}) }, emailStandIn());
  } catch (error) {
    // Said in the provider's terms, with what to do (v1-step5.md › 1).
    if (error instanceof MailError) throw new Error(said.email.problems[error.problem](providerNames(request.provider), error.message));
    throw error;
  }
  return oneChoiceAtATime(async () => {
    // Refused while working before anything is kept: never a new password beside the running session's old account
    // (step 5's review, C4 and E14).
    refuseWhileWorking();
    await secrets.set(secretNames.emailPassword, request.password.replace(/[\r\n]/g, "").trim());
    const current = (await readSettings(dataFolder)) ?? defaultSettings();
    await writeSettings(dataFolder, { ...current, email: account });
    emailSignInRefused = false;
    // Started again so the mail tools are there.
    if (surehand) await restartSurehand();
    return emailStatus();
  });
}

async function emailDisconnect(): Promise<WindowAnswers["email_disconnect"]> {
  return oneChoiceAtATime(async () => {
    if (surehand) refuseWhileWorking();
    const current = (await readSettings(dataFolder)) ?? defaultSettings();
    await writeSettings(dataFolder, { ...current, email: null });
    emailSignInRefused = false;
    await secrets.delete(secretNames.emailPassword).catch((error: unknown) => problem(said.email.notForgotten(words(error))));
    if (surehand) await restartSurehand();
    return emailStatus();
  });
}

// ---- The calendar (v1-step5.md › 5c): read-only, from its private address, or iCloud's by CalDAV.

const calendarTitles: Readonly<Record<CalendarProvider, string>> = { google: "Google Calendar", outlook: "Outlook", icloud: "iCloud Calendar", other: "Your calendar" };

async function calendarStatus(): Promise<WindowAnswers["calendar_status"]> {
  const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  // iCloud Mail connected: its address offered for iCloud Calendar, whose app-specific password is the same.
  const icloudMail = settings.email?.provider === "icloud" ? settings.email.address : null;
  const goesTo = await readsGoTo(settings, said.calendar);
  if (!settings.calendar) return { kind: "not_connected", goesTo, icloudMail };
  return { kind: "connected", provider: calendarTitles[settings.calendar.provider], goesTo, icloudMail };
}

/** Connects the calendar: read once first (the next week's events counted), so a refusal changes nothing. */
async function calendarConnect(request: WindowRequest & { method: "calendar_connect" }): Promise<WindowAnswers["calendar_connect"]> {
  const settings = (await readSettings(dataFolder)) ?? defaultSettings();
  let setting: CalendarSetting;
  let secret: string;
  if (request.provider === "icloud") {
    const user = typeof request.user === "string" ? request.user.trim() : "";
    const given = typeof request.password === "string" ? request.password.trim() : "";
    // The same app-specific password as iCloud Mail's, when that's the account.
    secret = given !== "" ? given : settings.email?.provider === "icloud" && settings.email.address === user ? ((await secrets.get(secretNames.emailPassword)) ?? "") : "";
    if (!user.includes("@") || secret === "") throw new Error(said.calendar.fillInIcloud);
    setting = { kind: "caldav", provider: "icloud", user };
  } else if (request.provider === "google" || request.provider === "outlook" || request.provider === "other") {
    secret = typeof request.address === "string" ? request.address.trim() : "";
    if (secret === "") throw new Error(said.calendar.fillInAddress);
    setting = { kind: "ics", provider: request.provider };
  } else throw new Error(said.calendar.fillInAddress);
  const caldavServer = process.env["SUREHAND_CALDAV_FOR_THIS_RUN"] || null;
  const count = await checkCalendar({ setting, secret: async () => secret, caldavServer, ...(settings.email ? { ownAddresses: [settings.email.address] } : {}) }, settings.timeZone);
  return oneChoiceAtATime(async () => {
    // Refused while working before anything is kept (step 5's review, C4).
    refuseWhileWorking();
    await secrets.set(secretNames.calendarSecret, secret);
    const current = (await readSettings(dataFolder)) ?? defaultSettings();
    await writeSettings(dataFolder, { ...current, calendar: setting });
    if (surehand) await restartSurehand();
    return { ...(await calendarStatus()), found: said.calendar.found(count) };
  });
}

async function calendarDisconnect(): Promise<WindowAnswers["calendar_disconnect"]> {
  return oneChoiceAtATime(async () => {
    if (surehand) refuseWhileWorking();
    const current = (await readSettings(dataFolder)) ?? defaultSettings();
    await writeSettings(dataFolder, { ...current, calendar: null });
    // Said, never swallowed: the address still in the key store is the person's to know about (C14).
    await secrets.delete(secretNames.calendarSecret).catch((error: unknown) => problem(said.calendar.notForgotten(words(error))));
    if (surehand) await restartSurehand();
    return calendarStatus();
  });
}

async function telegramStatus(): Promise<TelegramStatus> {
  const token = await secrets.get(secretNames.telegramToken);
  if (!token) return { kind: "not_connected" };
  const state = telegramState(dataFolder);
  const owner = await state.owner();
  telegramBot ??= owner?.botName ?? (await telegramApi(token, telegramBase() ? { base: telegramBase()! } : {}).getMe().then((bot) => bot.username ?? null).catch(() => null));
  const pairing = owner ? null : await state.pairing();
  const live = pairing && Date.parse(pairing.expiresAt) > Date.now() && telegramBot ? { link: `https://t.me/${telegramBot}?start=${pairing.code}`, expiresAt: pairing.expiresAt } : null;
  return { kind: "connected", bot: telegramBot ?? said.telegram.yourBot, paired: owner !== null, reached: telegramBot !== null, pairing: live };
}

/** A token from BotFather: checked with Telegram before it's kept, then hubnx Agent starts again with the bot, and a link to pair. */
async function telegramConnect(token: string): Promise<TelegramStatus> {
  const given = typeof token === "string" ? token.trim() : "";
  if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(given)) throw new Error(said.telegram.tokenLooksWrong);
  // Pairing needs hubnx Agent running to hear the person's Start (step 3's review, app 17).
  running();
  refuseWhileWorking();
  const bot = await telegramApi(given, telegramBase() ? { base: telegramBase()! } : {}).getMe().catch((error: unknown) => {
    throw new Error(telegramProblem(error));
  });
  // Asked again after Telegram's answer, which can take a while: a run that began meanwhile isn't cut off (app 16).
  refuseWhileWorking();
  await secrets.set(secretNames.telegramToken, given);
  telegramBot = bot.username ?? null;
  await telegramState(dataFolder).newPairing(new Date());
  await restartSurehand();
  return telegramStatus();
}

async function telegramNewLink(): Promise<TelegramStatus> {
  await telegramState(dataFolder).newPairing(new Date());
  return telegramStatus();
}

/** The bot let go: its token removed and its pairing forgotten; the bot itself stays the person's, in BotFather. */
async function telegramDisconnect(): Promise<TelegramStatus> {
  refuseWhileWorking();
  await secrets.delete(secretNames.telegramToken);
  await telegramState(dataFolder).forget();
  telegramBot = null;
  await restartSurehand();
  return telegramStatus();
}

// ---- Discord in the app (0.3 item 3): as Telegram's, with a code to send the bot instead of a link to press Start on.

const discordOptions = () => (discordBase() ? { base: discordBase()! } : {});

async function discordStatus(): Promise<DiscordStatus> {
  const token = await secrets.get(secretNames.discordToken);
  if (!token) return { kind: "not_connected" };
  const state = discordState(dataFolder);
  const owner = await state.owner();
  discordBot ??= await discordApi(token, discordOptions())
    .getMe()
    .then((bot) => ({ id: bot.id, name: bot.username }), () => null);
  const pairing = owner ? null : await state.pairing();
  const live = pairing && Date.parse(pairing.expiresAt) > Date.now() ? { code: pairing.code, expiresAt: pairing.expiresAt } : null;
  return {
    kind: "connected",
    bot: discordBot?.name ?? owner?.botName ?? said.discord.yourBot,
    paired: owner !== null,
    pairedWith: owner?.userName ?? null,
    reached: discordBot !== null,
    invite: discordBot ? discordInviteLink(discordBot.id) : null,
    pairing: live,
  };
}

/** A token from Discord's developer portal: checked with Discord before it's kept, then hubnx Agent starts again with the bot, and a code to send it. */
async function discordConnect(token: string): Promise<DiscordStatus> {
  const given = typeof token === "string" ? token.trim() : "";
  if (!looksLikeDiscordToken(given)) throw new Error(said.discord.tokenLooksWrong);
  // Pairing needs hubnx Agent running to hear the person's message (as Telegram's: step 3's review, app 17).
  running();
  refuseWhileWorking();
  // Asked again after Discord's answer, which can take a while: a run that began meanwhile isn't cut off (as Telegram's: app 16).
  const { bot } = await connectDiscord({ token: given, secrets, dataFolder, ...discordOptions(), beforeKeeping: refuseWhileWorking });
  discordBot = { id: bot.id, name: bot.username };
  await restartSurehand();
  return discordStatus();
}

async function discordNewCode(): Promise<DiscordStatus> {
  await discordState(dataFolder).newPairing(new Date());
  return discordStatus();
}

/** The bot let go: its token removed and its pairing forgotten; the app itself stays the person's, in the developer portal. */
async function discordDisconnect(): Promise<DiscordStatus> {
  refuseWhileWorking();
  await disconnectDiscord({ secrets, dataFolder });
  discordBot = null;
  await restartSurehand();
  return discordStatus();
}

/** The running hubnx Agent, or the plain words for why there's none: not chosen yet, failed, or still starting (step 3's review, app 6). */
function running(): RunningSurehand {
  if (!surehand) throw new Error(notRunningWords());
  return surehand;
}

function notRunningWords(): string {
  return state.kind === "failed" ? said.core.notRunning(state.reason) : state.kind === "choose_ai" ? said.core.chooseAiFirst : said.core.stillStarting;
}

/** Settings › Your assistant: what's chosen, whether SOUL.md's part is as set there, and a name from OpenClaw to offer. */
async function assistantNow(): Promise<WindowAnswers["assistant"]> {
  const current = running();
  const assistant = current.settings().assistant;
  const fromOpenClaw = openClawName(process.env, homedir(), checkFolderFor("openclaw"));
  const found = hermesPersona(process.env, homedir(), checkFolderFor("hermes"));
  // Offered only where "Use it" works: beside Settings' block, within SOUL.md's size (step 4's review, I8).
  const fromHermes = found !== null && (await personaFits(dataFolder, found)) ? found : null;
  const start = fromHermes === null ? null : Array.from(fromHermes.split("\n").filter((line) => !/^#{1,6}\s/.test(line.trim())).join(" ").replace(/\s+/g, " ").trim());
  return {
    assistant,
    tone: await current.toneState(),
    suggestion: fromOpenClaw && fromOpenClaw !== assistant.name ? { from: "OpenClaw", name: fromOpenClaw } : null,
    persona: start === null ? null : { from: "Hermes", start: `${start.slice(0, 120).join("")}${start.length > 120 ? "…" : ""}` },
  };
}

/** Hermes's persona into SOUL.md, read again now (never a text the window sends), as Settings › Your assistant offers it. */
async function usePersona(replaceOwn: boolean): Promise<WindowAnswers["use_persona"]> {
  const persona = hermesPersona(process.env, homedir(), checkFolderFor("hermes"));
  if (persona === null) throw new Error(said.settings.noPersona);
  return (await writePersonaOwn(dataFolder, persona, { replaceOwn })) === "has_own" ? "has_own" : "done";
}

// ---- Imports as screens (v1-step4.md › 4a), on the core's own pipeline: nothing of the command's is copied, and none
// of it needs hubnx Agent running (the welcome offers it before an AI is chosen).

/** What the person picked for an import, by source (ChatGPT's export, another app's folder), from the main process's dialog; never a path the window sends. */
const importPicked = new Map<SourceName, string>();

/** A folder given to a check run instead of this computer's own (unpackaged only: check-run.ts strips these). */
function checkFolderFor(source: SourceName): string | undefined {
  return process.env[`SUREHAND_IMPORT_${source.toUpperCase()}_FOR_THIS_RUN`] || undefined;
}

async function importSourceViews(): Promise<WindowAnswers["import_sources"]> {
  return (Object.keys(importSources) as SourceName[]).map((source) => {
    const title = sourceTitles[source];
    if (source === "chatgpt") return { source, title, how: { kind: "file" } };
    if (source === "memory") return { source, title, how: { kind: "paste", question: memoryQuestion } };
    const roots = importSources[source].find(process.env, homedir(), importPicked.get(source) ?? checkFolderFor(source));
    // Not found: where it looked, in the person's words, never the headless command's way to name a folder (I14).
    if (typeof roots === "string") return { source, title, how: { kind: "missing", looked: placeShown(/(?:isn't at|no folder at) (.+?)\.?(?: |$)/.exec(roots)?.[1] ?? "") } };
    return { source, title, how: { kind: "found", where: placeShown(Object.values(roots)[0] ?? "") } };
  });
}

async function importPreview(source: SourceName, pasted: string | undefined): Promise<WindowAnswers["import_preview"]> {
  if (!(source in importSources)) throw new Error("hubnx Agent can't bring in from there.");
  let given = importPicked.get(source) ?? checkFolderFor(source);
  if (source === "chatgpt" && !given) throw new Error(said.imports.chooseExportFirst);
  if (source === "memory") {
    // The answer pasted, kept in the data folder as the import's source, as the command keeps it.
    if (typeof pasted !== "string" || pasted.trim() === "") throw new Error(said.imports.pasteFirst);
    given = join(importsFolder(dataFolder), `pasted-${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
    await mkdir(importsFolder(dataFolder), { recursive: true, mode: 0o700 });
    await writeFile(given, pasted, { mode: 0o600 });
  }
  const roots = importSources[source].find(process.env, homedir(), given);
  if (typeof roots === "string") throw new Error(roots);
  const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  const plan = await importSources[source].plan({ dataFolder, roots, timeZone: settings.timeZone, now: new Date(), ...(given ? { given } : {}) });
  await savePlan(dataFolder, plan);
  const room = { "USER.md": await roomLeft(dataFolder, "USER.md"), "MEMORY.md": await roomLeft(dataFolder, "MEMORY.md") };
  const keys: ImportKey[] = [];
  for (const item of plan.items) {
    if (item.becomes.kind !== "key") continue;
    const key = item.becomes.key;
    // A company with a key here already keeps it: the one found isn't asked about, or brought in (I11).
    const alreadyKept = (await secrets.get(secretNameOfKey(key))) !== null;
    keys.push({ id: item.id, label: item.becomes.label, note: keyNote(plan, key), alreadyKept });
  }
  return { id: plan.id, view: previewView(plan, { room, timeZone: settings.timeZone, now: new Date() }), keys };
}

async function importApply(id: string, ticked: readonly string[], keepKeys: readonly string[]): Promise<WindowAnswers["import_apply"]> {
  const plan = await readPlan(dataFolder, id);
  const yesTo = new Set(keepKeys);
  // The model or a key changes what hubnx Agent runs on: never in the middle of work (step 2's review, app 5).
  const changesWhatRuns = plan.items.some((item) => ticked.includes(item.id) && (item.becomes.kind === "model" || item.becomes.kind === "key"));
  if (changesWhatRuns) refuseWhileWorking();
  const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  const folders = await checkFolders({ data: dataFolder, tools: settings.toolsFolder });
  let wantedModel: { readonly route: ModelRoute; readonly model: string } | null = null;
  let keptAny = false;
  const outcomes = await applyImport({
    dataFolder,
    folders,
    id,
    ticked: new Set(ticked),
    timeZone: settings.timeZone,
    readKeys: (locators) => importSources[plan.source].readKeys(plan, locators, join(importsFolder(dataFolder), ".reading")),
    // Asked once more in the sheet before applying, as the command asks at its prompt (v1-step4.md › 4a).
    keepKey: async (key: KeyFound, label: string, value: string) => {
      const item = plan.items.find((each) => each.becomes.kind === "key" && each.becomes.label === label);
      if (!item || !yesTo.has(item.id)) return "declined";
      const name = secretNameOfKey(key);
      if (await secrets.get(name)) return "already_kept";
      await secrets.set(name, value);
      keptAny = true;
      return "kept";
    },
    // Noted here and switched to below, once its key is known to be kept: applying never stops halfway for it.
    setModel: async (route, model) => {
      wantedModel = { route, model };
    },
  });
  // What it changes in what hubnx Agent runs on happens one at a time with Settings' changes, and never over work that
  // started while it applied (I3): then it's said, for the person to do in Settings.
  const wanted = wantedModel as { readonly route: ModelRoute; readonly model: string } | null;
  const notes: string[] = [];
  await oneChoiceAtATime(async () => {
    const busy = surehand !== null && status.kind !== "idle";
    let switched = false;
    if (wanted) {
      const problem = await importedModelProblem(wanted.route, wanted.model);
      if (problem) notes.push(problem);
      else if (busy) notes.push(said.imports.busyNoSwitch(wanted.model, routeName(wanted.route)));
      else {
        await switchTo(wanted.route, wanted.model, {});
        switched = true;
        notes.push(said.imports.switchedTo(routeName(wanted.route), wanted.model));
      }
    }
    // A kept key or bot token is what hubnx Agent starts with: started again on it.
    if (keptAny && !switched) {
      if (busy) notes.push(said.imports.busyRestartLater);
      else await restartSurehand();
    }
  });
  const note = notes.length > 0 ? notes.join(" ") : null;
  return { view: outcomesView(plan, outcomes), note };
}

// ---- The Memory screen (v1-step4.md › 4c): the core's memory and its record of changes, in the person's zone.

async function memoryNow(): Promise<WindowAnswers["memory"]> {
  const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  const now = new Date();
  const kept = (await keptToSearch(dataFolder)).map((row) => ({ id: row.id, title: said.memory.keptFrom(sourceTitles[row.source]), what: row.what.join(" · "), when: said.memory.broughtIn(calendarDate(new Date(row.madeAt), settings.timeZone, now)) }));
  return { ...(await memoryView(dataFolder, { timeZone: settings.timeZone, now })), kept };
}

/** "Kept to search" › Remove: the window's id is checked to be an import here, then that import's kept files go. */
async function memoryRemoveKept(id: unknown): Promise<WindowAnswers["memory_remove_kept"]> {
  if (typeof id !== "string" || !/^[0-9]{8}-[0-9]{6}-[a-z_]+$/.test(id)) throw new Error("That isn't an import here.");
  await removeKept(dataFolder, id);
  return said.memory.keptRemoved;
}

/** A line added, edited or forgotten by the person: the window's request is data, so it's checked here, at the edge. */
async function memoryChange(file: unknown, change: unknown): Promise<WindowAnswers["memory_change"]> {
  if (!isMemoryLineFile(file)) throw new Error("That isn't one of hubnx Agent's memory files.");
  const given = (typeof change === "object" && change !== null ? change : {}) as Record<string, unknown>;
  const text = (name: string) => (typeof given[name] === "string" ? (given[name] as string) : "");
  const lineChange = given["kind"] === "add" ? ({ kind: "add", line: text("line") } as const) : given["kind"] === "replace" ? ({ kind: "replace", old: text("old"), new: text("new") } as const) : given["kind"] === "remove" ? ({ kind: "remove", line: text("line") } as const) : null;
  if (!lineChange) throw new Error("A line can be added, edited or forgotten here.");
  const result = await changeLine(dataFolder, file, lineChange, { kind: "you" });
  // Said in the person's words, never the AI's (step 4's review, memory 9).
  if (!result.done) return { kind: "refused", reason: result.problem === "full" && (file === "USER.md" || file === "MEMORY.md") ? said.memory.full(memoryFileTitles[file], result.tooLongBy ?? 0) : result.problem === "full" ? said.memory.problems.changed_since : said.memory.problems[result.problem] };
  const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  const until = lineChange.kind === "remove" ? calendarDate(new Date(Date.now() + forgetUndoDays * 86_400_000), settings.timeZone, new Date()) : null;
  return { kind: "done", changeId: result.changeId, until };
}

async function memoryUndo(id: unknown): Promise<WindowAnswers["memory_undo"]> {
  if (typeof id !== "string") throw new Error("That isn't a change hubnx Agent made.");
  const result = await undoMemoryChange(dataFolder, id);
  return result.done ? { kind: "done" } : { kind: "refused", reason: result.reason };
}

/**
 * A line the person forgot: never one still in memory, and only one the record shows forgotten and not put back, so the
 * window's words can't drive a search and delete of anything else (step 4's review, F15).
 */
async function forgottenLine(line: unknown): Promise<string> {
  if (typeof line !== "string" || line.trim() === "") throw new Error("Say which line was forgotten.");
  const fact = line.trim();
  const view = await memoryNow();
  if (view.files.some((file) => file.lines.some((each) => each.text === fact))) throw new Error(said.memory.forgetFirst);
  const changes = await memoryChanges(dataFolder);
  const undone = new Set(changes.flatMap((change) => (change.undoes ? [change.undoes] : [])));
  if (!changes.some((change) => change.before === fact && change.after === null && change.undoes === null && !undone.has(change.id))) throw new Error(said.memory.notForgotten);
  return fact;
}

async function memoryCopies(line: unknown): Promise<WindowAnswers["memory_copies"]> {
  const fact = await forgottenLine(line);
  const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  // A note's time ("09:00 …") isn't part of the fact.
  const found = await findCopies(dataFolder, fact.replace(/^\d{1,2}:\d{2}\s+/, ""), { timeZone: settings.timeZone, now: new Date() });
  return { found: found.copies.map(({ id, where, when, sentence, startsTicked }) => ({ id, where, when, sentence, startsTicked })), words: copiesWords(found.copies), chats: await connectedChats(), notSearched: found.notSearched };
}

/**
 * "Delete those too": never while hubnx Agent works, and with hubnx Agent stopped throughout, so no message from Telegram, no
 * schedule and no reply is written into a file while it's being edited (step 4's review, F3); started again after, on
 * the edited conversations. One at a time with the AI's other changes.
 */
async function memoryDeleteCopies(line: unknown, ids: unknown): Promise<WindowAnswers["memory_delete_copies"]> {
  const fact = await forgottenLine(line);
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) throw new Error("Say which copies to delete.");
  return oneChoiceAtATime(async () => {
    refuseWhileWorking();
    const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
    const wasRunning = surehand !== null;
    if (surehand) {
      await surehand.stop();
      surehand = null;
      window = null;
    }
    try {
      const removed = await deleteCopies(dataFolder, fact.replace(/^\d{1,2}:\d{2}\s+/, ""), new Set(ids as string[]), { timeZone: settings.timeZone, now: new Date() });
      return said.memory.forgottenIn(copiesWords(removed));
    } finally {
      if (wasRunning) await start();
    }
  });
}

/** The imports made, newest first: what each brought in, or that it was undone. */
async function importRows(): Promise<WindowAnswers["imports"]> {
  const names = (await readdir(importsFolder(dataFolder)).catch(() => [] as string[])).filter((name) => /^[0-9]{8}-[0-9]{6}-[a-z_]+$/.test(name)).sort().reverse();
  const rows: Awaited<WindowAnswers["imports"]>[number][] = [];
  const timeZone = (surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings()).timeZone;
  for (const name of names) {
    const plan = await readPlan(dataFolder, name).catch((): ImportPlan | null => null);
    if (!plan) continue;
    const folder = importFolder(dataFolder, name);
    const applied = await readFile(join(folder, "applied.json"), "utf8").then((text) => JSON.parse(text) as { outcomes: readonly { outcome: string }[] }, () => null);
    const undone = await readFile(join(folder, "undone.json"), "utf8").then(() => true, () => false);
    // Started and not finished (hubnx Agent quit or stopped mid-way): it can be finished, never shown as only looked at (I5).
    const stopped = !applied && (await readFile(join(folder, "applying.json"), "utf8").then(() => true, () => false));
    rows.push({ id: name, title: sourceTitles[plan.source], when: describeWhen(new Date(plan.madeAt), timeZone, new Date()), state: undone ? "undone" : applied ? "applied" : stopped ? "stopped" : "previewed", broughtIn: applied ? applied.outcomes.filter((each) => each.outcome === "brought_in").length : null });
  }
  return rows;
}

/** One undo at a time: a second press waits for the first and is refused as done already (I9). */
let undoing: Promise<unknown> = Promise.resolve();
async function importUndo(id: string): Promise<WindowAnswers["import_undo"]> {
  const run = undoing.then(async () => {
    const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
    const left = await undoImport(dataFolder, await checkFolders({ data: dataFolder, tools: settings.toolsFolder }), id);
    // "Undone" alone only when all of it went back; otherwise what stayed, in one breath (I10).
    return left.length === 0 ? [said.imports.undone] : [said.imports.undoneExcept, ...left];
  });
  undoing = run.catch(() => undefined);
  return run;
}

/** Finishing an apply that stopped partway: what was ticked then, applied again (each step skips what's done); keys aren't asked again. */
async function importFinish(id: string): Promise<WindowAnswers["import_apply"]> {
  if (!/^[0-9]{8}-[0-9]{6}-[a-z_]+$/.test(id)) throw new Error("That isn't an import here.");
  const marker = JSON.parse(await readFile(join(importFolder(dataFolder, id), "applying.json"), "utf8")) as { readonly ticked?: readonly string[] };
  if (!marker.ticked) throw new Error(said.imports.cantFinish);
  return importApply(id, marker.ticked, []);
}

/** One of the Schedules sheet's buttons: the window's request is data, so the action is checked here, at the edge. */
async function scheduleAction(id: unknown, action: unknown): Promise<WindowAnswers["schedule_action"]> {
  if (typeof id !== "string" || !scheduleActions.includes(action as ScheduleAction)) throw new Error("That isn't something a schedule can do.");
  const schedules = running().schedules;
  switch (action as ScheduleAction) {
    case "pause":
      return schedules.pause(id);
    case "resume":
      return schedules.resume(id);
    case "delete":
      return schedules.remove(id);
    case "run_now":
      return schedules.runNow(id);
    case "check_only":
      // A page that doesn't answer is given up on by the check's own time limit (schedules/checks.ts).
      return schedules.checkOnly(id, new AbortController().signal);
  }
}

/** A day of the log in the person's zone, today when none is named; the day before to load next (v1-step3.md › 3a). */
async function logPage(day: string | null): Promise<WindowAnswers["log"]> {
  const surehand = running();
  const zone = surehand.settings().timeZone;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const asked = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= today ? day : today;
  const [year, month, date] = asked.split("-").map(Number) as [number, number, number];
  // Ninety days back at most: the log's own files go further, but the screen stops there.
  const before = new Date(Date.UTC(year, month - 1, date - 1)).toISOString().slice(0, 10);
  const oldest = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
  return { day: asked, title: calendarDayWords(asked, today), today: asked === today, rows: await surehand.log(asked), earlier: before >= oldest ? before : null };
}

/** Stopped in order and started again on what's kept now (a new channel, another model). */
async function restartSurehand(): Promise<void> {
  if (surehand) {
    await surehand.stop();
    surehand = null;
    window = null;
  }
  await start();
}

/** Each company's models with what a reminder costs on each (v1-step2.md › 2d). */
function keyedOffers(): readonly KeyedOffer[] {
  const now = new Date();
  return keyedChoices.map((choice) => ({
    route: choice.route,
    company: choice.company,
    keyPage: choice.keyPage,
    startingModel: startingTier(choice).model,
    tiers: choice.tiers.map((tier) => ({ model: tier.model, name: tier.name, offer: { kind: "priced", tier: tier.tier, reminderUsd: reminderCostUsd(choice.route, tier.model, now) } })),
  }));
}

/** The models to choose from on this route: a plan's own, a company's tiers, or what this computer fits. */
async function offersFor(route: ModelRoute): Promise<readonly TierOffer[]> {
  if (route === "chatgpt") return ((await planModels()) ?? []).map((each) => ({ model: each.model, name: each.name, offer: { kind: "plan" } }));
  if (route === "ollama") {
    const [downloaded, speeds, saved] = await Promise.all([ollamaModels(), readLocalSpeeds(dataFolder), readSettings(dataFolder)]);
    const fitting = localModelsFitting(totalmem());
    const computer = localComputer(saved);
    return fitting.map((each) => ({ model: each.model, name: each.name, offer: { kind: "local", fit: each.fit, downloadGb: each.downloadGb, downloaded: isDownloaded(downloaded ?? [], each.model), slowReplySeconds: slowReplySeconds(each, fitting, speeds, computer) } }));
  }
  if (route === "lmstudio") return (await lmStudioOffers(await readLocalSpeeds(dataFolder)))?.offers ?? [];
  return keyedOffers().find((offer) => offer.route === route)?.tiers ?? [];
}

/** What LM Studio offers when its server runs here (roadmap › Now and next 6), each slow only as measured; null when it isn't. */
async function lmStudioOffers(speeds: Awaited<ReturnType<typeof readLocalSpeeds>>): Promise<{ readonly offers: readonly TierOffer[]; readonly withoutTools: number } | null> {
  const models = await lmStudioModels();
  if (models === null) return null;
  const { usable, withoutTools } = usableLmStudioModels(models);
  return { offers: usable.map((each) => ({ model: each.model, name: each.name, offer: { kind: "lm_studio", loaded: each.loadedContext !== null, toolUse: each.toolUse === true ? true : null, slowReplySeconds: slowReplySecondsUnplaced(speeds, each.model) } })), withoutTools };
}

/** What the local AI's speed is judged against (v1-step8.md › 3): the model in use, and what this computer is. */
const localComputer = (saved: Settings | null) => ({ inUse: saved?.route === "ollama" ? saved.model : null, withoutGraphicsChip: knownWithoutGraphicsChip(process.platform, appleChip), appleSilicon: appleChip });
// An Apple chip, or a check that stands in for one (the first-run check proves the stronger AI's offer on any Mac); the
// check's variable never reaches an install (electron/check-run.ts).
const appleChip = isAppleSilicon || process.env["SUREHAND_APPLE_CHIP_FOR_THIS_RUN"] === "1";

const isDownloaded = (downloaded: readonly string[], model: string) => downloaded.some((name) => name === model || name === `${model}:latest`);

/**
 * Another model from the same company, for conversations and for schedules: kept, and hubnx Agent started again on the
 * same conversation, which goes on with the new model (core/src/agent/session-log.ts › model_changed).
 */
async function changeModel(model: string, scheduleModel: string): Promise<CoreSettings> {
  return oneChoiceAtATime(() => changeModelNow(model, scheduleModel));
}

/** Never in the middle of work: a restart would cut a turn off and withdraw its cards (step 2's review, app 5). */
function refuseWhileWorking(): void {
  if (surehand && status.kind !== "idle") throw new Error(status.kind === "waiting" ? said.core.cardWaitingForChange : said.core.busyForChange);
}

// Choosing the AI and changing its model one at a time; a new choice ends a sign-in still waiting for the browser,
// so it can't switch the AI later behind the person's back (step 2's review, app 7).
let choosing: Promise<unknown> = Promise.resolve();
let signingIn: AbortController | null = null;
function oneChoiceAtATime<T>(work: () => Promise<T>): Promise<T> {
  signingIn?.abort();
  const next = choosing.then(work, work);
  choosing = next.catch(() => undefined);
  return next;
}

async function changeModelNow(model: string, scheduleModel: string): Promise<CoreSettings> {
  refuseWhileWorking();
  const kept = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  const offers = await offersFor(kept.route);
  const offered = offers.map((each) => each.model);
  // This computer's: only a model already downloaded, since hubnx Agent would otherwise stop until it is.
  const notYet = offers.find((each) => each.model === model && each.offer.kind === "local" && !each.offer.downloaded);
  if (notYet) throw new Error(said.firstRun.notDownloaded);
  // One of the company's tiers, or what's already set (a model the headless command chose), kept.
  const allowed = async (chosen: string, current: string) => offered.includes(chosen) || chosen === current || (await offeredBy(kept.route, chosen, offers));
  if (!(await allowed(model, kept.model)) || !(await allowed(scheduleModel, scheduleModelOf(kept)))) throw new Error(said.firstRun.unknownAi);
  if (surehand) {
    await surehand.stop();
    surehand = null;
    window = null;
  }
  // The same model keeps the price it was chosen with: the catalog may not have been read in this run (models 4).
  await writeSettings(dataFolder, { ...kept, model, scheduleModel, catalogPrice: model === kept.model ? kept.catalogPrice : catalogPriceOf(kept.route, model) });
  await start();
  return coreSettings();
}

/** A change from Settings, checked here at the edge: what the window sends is data. */
// Settings changed before any AI was chosen: kept here until the choice, so the first run's choice still comes first
// (writing settings.json would skip it next time: step 2's review, app 8).
let beforeChoosing: LiveSettings = {};

async function changeSettings(changes: LiveSettings): Promise<CoreSettings> {
  const cap = changes.monthlyCapUsd;
  if (cap !== undefined && !(Number.isFinite(cap) && cap >= 0 && cap <= 10_000)) throw new Error("The monthly limit is an amount in dollars, from $0 to $10,000.");
  if (changes.quietHours !== undefined && !isQuietHours(changes.quietHours)) throw new Error("Quiet hours are whole hours of the day.");
  const checked: LiveSettings = { ...(cap !== undefined ? { monthlyCapUsd: cap } : {}), ...(changes.quietHours ? { quietHours: changes.quietHours } : {}) };
  if (surehand) settings = await surehand.changeSettings(checked);
  else {
    const saved = await readSettings(dataFolder);
    if (!saved) beforeChoosing = { ...beforeChoosing, ...checked };
    else {
      // Not running: the file is the settings, read at the next start.
      const current = { ...saved, ...checked };
      await writeSettings(dataFolder, current);
      settings = current;
    }
  }
  // The meter shows the new limit at once (step 2's review, app 11).
  void sendMeter();
  return coreSettings();
}

/** Under the message box: this month's spend against the limit, or who pays (v1-screens.md › Step 2). */
async function meter(): Promise<Meter | null> {
  if (!surehand) return null;
  const current = surehand.settings();
  const payer = routePayer(current.route);
  if (payer === "plan") return { kind: "plan", manageUsage: chatGptUsagePage };
  if (payer === "this_computer") return { kind: "this_computer", ai: routeName(current.route) };
  return { kind: "per_call", spentUsd: await surehand.spentThisMonth().catch(() => null), capUsd: current.monthlyCapUsd };
}

async function sendMeter(): Promise<void> {
  const now = await meter();
  if (now) toWindow({ type: "meter", meter: now });
}

/** What "Choose your AI" offers on this computer: the keyed AIs, the local model for its memory, setups to bring over. */
async function aiChoices(): Promise<AiChoices> {
  const [models, speeds, saved] = await Promise.all([ollamaModels(), readLocalSpeeds(dataFolder), readSettings(dataFolder)]);
  const lmStudio = await lmStudioOffers(speeds);
  const local = firstLocalModel(totalmem());
  const stronger = localModelFor(totalmem());
  const fitting = localModelsFitting(totalmem());
  const computer = localComputer(saved);
  // The stronger one only where it will answer quickly too (v1-step8.md › 3; step 8's review, speed 1).
  const inUse = fitting.find((each) => each.model === computer.inUse);
  const strongerOffered = stronger.model !== local.model && inUse !== undefined && strongerQuickHere(speeds, inUse, stronger, appleChip);
  // "A minute or more a reply" only where that's what's measured or known (speed 8).
  const slowHere = (slowReplySeconds(local, fitting, speeds, computer) ?? 0) >= 45;
  const found = (find: () => unknown) => {
    try {
      return typeof find() !== "string";
    } catch {
      return false;
    }
  };
  return {
    keyed: keyedOffers(),
    current: saved?.route ?? null,
    local: { running: models !== null, memoryGb: Math.round(totalmem() / 1024 ** 3), model: local.model, name: local.name, fit: local.fit, downloadGb: local.downloadGb, minutes: downloadMinutes(local.downloadGb), downloaded: isDownloaded(models ?? [], local.model), slowHere, stronger: !strongerOffered ? null : { model: stronger.model, name: stronger.name, downloadGb: stronger.downloadGb, minutes: downloadMinutes(stronger.downloadGb), downloaded: isDownloaded(models ?? [], stronger.model) }, lmStudio },
    found: { openclaw: found(() => importSources.openclaw.find(process.env, homedir(), checkFolderFor("openclaw"))), hermes: found(() => importSources.hermes.find(process.env, homedir(), checkFolderFor("hermes"))) },
  };
}

/**
 * The AI to use from now on. Its key or sign-in is kept first, so a failure changes nothing; a switch then asks the
 * AI before for a handover, stops hubnx Agent, keeps the choice and starts again, fresh (v1-step2.md › How).
 */
async function chooseAi(choice: AiChoice): Promise<void> {
  return oneChoiceAtATime(() => chooseAiNow(choice));
}

async function chooseAiNow(choice: AiChoice): Promise<void> {
  refuseWhileWorking();
  let route: ModelRoute;
  let model: string;
  if (choice.kind === "plan") {
    try {
      // SUREHAND_CHATGPT_ISSUER: a stand-in's address, set only by the app's checks, so a check never reaches OpenAI.
      const issuer = process.env["SUREHAND_CHATGPT_ISSUER"];
      signingIn = new AbortController();
      await signInToChatGPT(secrets, { openBrowser: async (url) => toMain({ type: "open_url", url }), signal: signingIn.signal, ...(issuer ? { issuer } : {}) });
      // Searchable: the first real sign-in's outcome is read from here (v1-step2.md › Decided 1).
      console.error("surehand_chatgpt_sign_in outcome=succeeded");
    } catch (error) {
      console.error(`surehand_chatgpt_sign_in outcome=failed reason=${JSON.stringify(words(error))}`);
      // The sign-in's own errors start with its name, which the sentence already says.
      const why = words(error).replace(/^Sign in with ChatGPT: /, "");
      throw new Error(said.firstRun.signInFailed(why.charAt(0).toLowerCase() + why.slice(1)));
    }
    route = "chatgpt";
    // The best the plan allows: its own catalog's first, read afresh for this sign-in.
    planCatalog = null;
    model = (await planModels())?.[0]?.model ?? planModel;
  } else if (choice.kind === "key") {
    const offered = keyedChoices.find((each) => each.route === choice.route);
    const key = typeof choice.key === "string" ? choice.key.trim() : "";
    if (!offered) throw new Error(said.firstRun.unknownAi);
    if (key === "" || key.length > 500 || /\s/.test(key)) throw new Error(said.firstRun.keyLooksWrong);
    if (!(Number.isFinite(choice.monthlyCapUsd) && choice.monthlyCapUsd >= 0 && choice.monthlyCapUsd <= 10_000)) throw new Error(said.firstRun.limitLooksWrong);
    if (!offered.tiers.some((tier) => tier.model === choice.model) && !(await offeredBy(offered.route, choice.model, []))) throw new Error(said.firstRun.unknownAi);
    await secrets.set(secretNames.modelKey(offered.route), key);
    route = offered.route;
    model = choice.model;
  } else if (choice.runner === "lmstudio") {
    // Only one it offers now: LM Studio may have dropped it since the chooser opened.
    const offers = (await lmStudioOffers(await readLocalSpeeds(dataFolder)))?.offers ?? [];
    if (!offers.some((each) => each.model === choice.model)) throw new Error(said.firstRun.notInLmStudio);
    route = "lmstudio";
    model = choice.model;
  } else {
    const models = (await ollamaModels()) ?? [];
    if (!models.some((name) => name === choice.model || name === `${choice.model}:latest`)) throw new Error(said.firstRun.notDownloaded);
    route = "ollama";
    model = choice.model;
  }
  await switchTo(route, model, choice.kind === "key" ? { monthlyCapUsd: choice.monthlyCapUsd } : {});
}

/**
 * hubnx Agent on another AI, the one way it changes (Settings' choice, an import's: step 4's review, I1): the AI before
 * asked for a handover, hubnx Agent stopped, the choice kept with what was set before choosing, started again, and a
 * switch starts the conversation fresh from the handover, marked in the thread. Called one at a time.
 */
async function switchTo(route: ModelRoute, model: string, extra: Partial<Settings>): Promise<void> {
  const before = surehand ? routeName(surehand.settings().route) : null;
  const handover = surehand ? await surehand.handover().catch(() => null) : null;
  if (surehand) {
    await surehand.stop();
    surehand = null;
    window = null;
  }
  const kept = { ...((await readSettings(dataFolder)) ?? defaultSettings()), ...beforeChoosing };
  beforeChoosing = {};
  // A new company's schedules start on its lowest-cost model again.
  await writeSettings(dataFolder, { ...kept, route, model, scheduleModel: null, catalogPrice: catalogPriceOf(route, model), ...extra });
  await start();
  // (Read afresh: start() set them again.)
  const started = surehand as RunningSurehand | null;
  const channel = window as AppChannel | null;
  if (before !== null && started && channel) await started.newConversation(channel, { ai: routeName(route), from: before, handover });
}

/** Why an import's AI can't be switched to here, as Settings would refuse it (I2); null when it can. */
async function importedModelProblem(route: ModelRoute, model: string): Promise<string | null> {
  const credential = credentialNeeded(route);
  if (credential === "chatgpt_sign_in" || (credential === "api_key" && !(await secrets.get(secretNames.modelKey(route))))) return said.imports.modelNeedsKey(routeName(route));
  if (route === "ollama") {
    const models = (await ollamaModels()) ?? [];
    return models.some((name) => name === model || name === `${model}:latest`) ? null : said.imports.modelNotHere(model, routeName(route));
  }
  if (route === "lmstudio") return (await lmStudioModels())?.some((each) => each.model === model) ? null : said.imports.modelNotHere(model, routeName(route));
  const offered = keyedChoices.find((each) => each.route === route);
  const known = offered?.tiers.some((tier) => tier.model === model) || (await offeredBy(route, model, []));
  return known ? null : said.imports.modelNotHere(model, routeName(route));
}

async function pullModel(model: string): Promise<null> {
  // Only a model this computer runs well.
  if (!localModelsFitting(totalmem()).some((each) => each.model === model)) throw new Error(said.firstRun.unknownAi);
  // Recorded as hubnx Agent's own download only when Ollama didn't have it already (step 6: Delete all offers just these).
  const had = (await ollamaModels())?.includes(model) ?? false;
  await pullOllamaModel(model, (completed, total) => toWindow({ type: "pull", model, completed, total }));
  if (!had) await notePulledModel(dataFolder, model).catch((error: unknown) => console.error(`surehand_pulled_model_unrecorded: ${words(error)}`));
  return null;
}

async function answer(request: WindowRequest): Promise<WindowAnswers[WindowRequest["method"]]> {
  if (request.method === "settings") return coreSettings();
  if (request.method === "change_settings") return changeSettings(request.changes);
  if (request.method === "ai_choices") return aiChoices();
  if (request.method === "pull_model") return pullModel(request.model);
  if (request.method === "choose_ai") return chooseAi(request.choice).then(() => null);
  if (request.method === "change_model") return changeModel(request.model, request.scheduleModel);
  if (request.method === "telegram_status") return telegramStatus();
  if (request.method === "discord_status") return discordStatus();
  if (request.method === "email_status") return emailStatus();
  if (request.method === "calendar_status") return calendarStatus();
  if (request.method === "calendar_connect") return calendarConnect(request);
  if (request.method === "calendar_disconnect") return calendarDisconnect();
  if (request.method === "email_connect") return emailConnect(request);
  if (request.method === "email_disconnect") return emailDisconnect();
  if (request.method === "log") return logPage(request.day);
  if (request.method === "schedules") return running().schedules.list();
  if (request.method === "import_sources") return importSourceViews();
  if (request.method === "import_preview") return importPreview(request.source, request.pasted);
  if (request.method === "import_apply") return importApply(request.id, request.ticked, request.keepKeys);
  if (request.method === "imports") return importRows();
  if (request.method === "import_undo") return importUndo(request.id);
  if (request.method === "import_finish") return importFinish(request.id);
  if (request.method === "memory") return memoryNow();
  if (request.method === "memory_change") return memoryChange(request.file, request.change);
  if (request.method === "memory_undo") return memoryUndo(request.id);
  if (request.method === "memory_remove_kept") return memoryRemoveKept(request.id);
  if (request.method === "memory_copies") return memoryCopies(request.line);
  if (request.method === "memory_delete_copies") return memoryDeleteCopies(request.line, request.ids);
  if (request.method === "assistant") return assistantNow();
  if (request.method === "change_assistant") return running().changeAssistant(request.assistant, { replaceEdited: request.replaceEdited === true });
  if (request.method === "use_persona") return usePersona(request.replaceOwn === true);
  if (request.method === "schedule_action") return scheduleAction(request.id, request.action);
  if (request.method === "telegram_connect") return oneChoiceAtATime(() => telegramConnect(request.token));
  if (request.method === "telegram_new_link") return telegramNewLink();
  if (request.method === "telegram_disconnect") return oneChoiceAtATime(() => telegramDisconnect());
  if (request.method === "discord_connect") return oneChoiceAtATime(() => discordConnect(request.token));
  if (request.method === "discord_new_code") return discordNewCode();
  if (request.method === "discord_disconnect") return oneChoiceAtATime(() => discordDisconnect());
  if (request.method === "cancel_choice") {
    signingIn?.abort();
    return null;
  }
  if (request.method === "openrouter_models") return openRouterModels();
  if (!surehand || !window) throw new Error(notRunningWords());
  switch (request.method) {
    case "thread":
      return window.thread();
    case "say":
      // Answered when the turn ends; the reply reaches the window as an entry before that.
      void window.say(request.text, filesFromWindow(request.files)).catch((error: unknown) => problem(said.core.notAnswered(words(error))));
      return null;
    case "answer_card":
      return window.answer(request.cardId, request.choice, request.reason);
    case "stop_work":
      return surehand.stopWork();
    case "ask_again":
      // Answered when the new card has been; what comes of it reaches the window as entries.
      void surehand.askAgain(window, request.callId).catch((error: unknown) => problem(said.core.notAskedAgain(words(error))));
      return null;
  }
}

function connect(next: MessagePortMain): void {
  // One window at a time: a reloaded or reopened window brings a new port.
  port?.close();
  port = next;
  next.on("message", (event) => {
    const { call, request } = event.data as WindowCall;
    answer(request).then(
      (value) => toWindow({ type: "answer", call, value }),
      (error: unknown) => toWindow({ type: "refused", call, reason: words(error) }),
    );
  });
  next.start();
  toWindow({ type: "state", state });
  toWindow({ type: "status", status });
}

/** Stops hubnx Agent in order (core/src/running/start.ts) and ends this process; the main process waits for it. */
async function quit(): Promise<void> {
  try {
    await surehand?.stop();
  } catch (error) {
    console.error(`surehand_stop_failed: ${words(error)}`);
  }
  process.exit(0);
}

parent.on("message", (event) => {
  const message = event.data as ToCore;
  if (message.type === "secret_answer") {
    const waiting = secretAnswers.get(message.call);
    secretAnswers.delete(message.call);
    if (message.failed !== null) waiting?.reject(new Error(message.failed));
    else waiting?.resolve(message.value);
  } else if (message.type === "window_port" && event.ports[0]) connect(event.ports[0]);
  else if (message.type === "import_file" && typeof message.path === "string" && typeof message.source === "string" && message.source in importSources) importPicked.set(message.source as SourceName, message.path);
  else if (message.type === "stop_work") surehand?.stopWork();
  else if (message.type === "answer_no") window?.answer(message.cardId, "no");
  else if (message.type === "start_fresh" && surehand && window) void surehand.newConversation(window).catch((error: unknown) => problem(said.core.notStartedFresh(words(error))));
  else if (message.type === "restarted_for_security") void sayRestartedForSecurity(message.at);
  else if (message.type === "quit") void quit();
});

/** The thread says the restart a security update made, in the person's clock (v1-step6.md › Decided 1). */
async function sayRestartedForSecurity(at: string): Promise<void> {
  const settings = surehand?.settings() ?? (await readSettings(dataFolder)) ?? defaultSettings();
  // Sent once hubnx Agent runs, so its window channel is there.
  if (!window) return console.error("surehand_notice_unwritten: no window channel yet");
  await window.notice(new Date().toISOString(), said.updates.restartedForSecurity(clockTime(at, settings.timeZone))).catch((error: unknown) => console.error(`surehand_notice_unwritten: ${words(error)}`));
}

void start();
