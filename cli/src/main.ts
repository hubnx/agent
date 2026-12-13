#!/usr/bin/env node
// `surehand`: one person's hubnx Agent, run from a terminal on their computer (or an always-on one). Plain words in
// everything it prints; keys asked for without echo and kept in the keychain (docs/port/telegram.md › 8).

import { telegramApi, telegramChannel, telegramChannelMaker, telegramProblem, telegramState } from "@surehand/core/channels/telegram";
import { credentialNeeded, isModelRoute, type RouteCredential } from "@surehand/core/models";
import { credentialFrom, currentSystemZone, defaultDataFolder, defaultSettings, readSettings, secretNames, startSurehand, writeSettings, type Settings } from "@surehand/core/running";
import { fileSpendLedger, macKeychain, type SecretStore } from "@surehand/core/safety";
import { localeClockStyle, localeDateOrder, scheduleStore, useClockStyle, useComputerZone, useDateOrder } from "@surehand/core/schedules";
import { ask } from "./ask.ts";
import { applyNamed, importFrom, importMemory, undoNamed } from "./import.ts";

// Times in words as this computer's locale shows them (LANG), 12- or 24-hour.
useClockStyle(localeClockStyle());
useDateOrder(localeDateOrder());
useComputerZone(currentSystemZone);

const usage = `hubnx Agent: your personal agent, on this computer.

  surehand setup [--route ROUTE] [--model MODEL] [--cap DOLLARS] [--tools FOLDER]
      Choose the model and its key (kept in the keychain), and the month's spending cap.
  surehand telegram connect
      Connect your own Telegram bot (made with BotFather) and pair it with your Telegram account.
  surehand run
      Run hubnx Agent until you press Ctrl-C.
  surehand status
      Show the settings, the pairing, this month's spending and the schedules.
  surehand import openclaw [FOLDER] | hermes [FOLDER] | claude-code [FOLDER] | chatgpt EXPORT | memory [FILE]
      Bring in what OpenClaw or Hermes knows, your Claude Code instructions and skills, your ChatGPT conversations
      (its data export), or an assistant's memory (a question to ask it): a preview to tick first, then only what
      you ticked.
  surehand import apply [NAME] | surehand import undo NAME
      Bring in what's ticked in a preview; put things back as they were.`;

function flag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

async function setup(args: readonly string[]): Promise<void> {
  const dataFolder = defaultDataFolder();
  const before = (await readSettings(dataFolder)) ?? defaultSettings();
  const route = flag(args, "route") ?? before.route;
  if (!isModelRoute(route)) throw new Error(`"${route}" isn't a route hubnx Agent knows`);
  const cap = Number(flag(args, "cap") ?? before.monthlyCapUsd);
  if (!Number.isFinite(cap) || cap < 0) throw new Error("The cap is an amount in dollars, like 10");
  const settings: Settings = { ...before, route, model: flag(args, "model") ?? before.model, monthlyCapUsd: cap, toolsFolder: flag(args, "tools") ?? before.toolsFolder };
  if (credentialNeeded(route) === "api_key") {
    const secrets = macKeychain();
    const existing = await secrets.get(secretNames.modelKey(route));
    const key = await ask(existing ? `A ${route} key is kept already; paste a new one, or press Return to keep it: ` : `Paste your ${route} key (it's kept in this computer's keychain): `, { hidden: true });
    if (key !== "") await secrets.set(secretNames.modelKey(route), key);
    else if (!existing) throw new Error(`The ${route} route needs a key`);
  }
  await writeSettings(dataFolder, settings);
  console.log(`Saved: ${settings.route}, model ${settings.model}, a cap of $${settings.monthlyCapUsd.toFixed(2)} a month. hubnx Agent's folder for files: ${settings.toolsFolder}`);
}

async function connectTelegram(): Promise<void> {
  const dataFolder = defaultDataFolder();
  const secrets = macKeychain();
  // A token kept already (an import from OpenClaw brings one) is used unless a new one is pasted.
  const kept = await secrets.get(secretNames.telegramToken);
  if (!kept) console.log("In Telegram, open @BotFather, send /newbot, and follow its questions. Then send it /setjoingroups, choose your bot, and pick Disable (hubnx Agent doesn't join groups).");
  const typed = await ask(kept ? "A bot token is kept already (from setup or an import): press Return to use it, or paste a new one: " : "Paste the token BotFather gave you: ", { hidden: true });
  const token = typed || kept || "";
  if (!token) throw new Error("No token was given.");
  const api = telegramApi(token);
  const bot = await api.getMe().catch((error: unknown) => {
    throw new Error(telegramProblem(error));
  });
  await secrets.set(secretNames.telegramToken, token);
  const { toolsFolder, timeZone } = (await readSettings(dataFolder)) ?? defaultSettings();
  const channel = telegramChannel({ api, state: telegramState(dataFolder), attachments: { dataFolder, toolsFolder, timeZone }, onMessage: async () => "kept_for_restart" as const, onProblem: (text) => console.error(text) });
  await channel.start();
  if (channel.paired()) {
    console.log(`Connected @${bot.username}; it was already paired.`);
    await channel.stop();
    return;
  }
  const { link, expiresAt } = await channel.pairingLink();
  console.log(`Found your bot, @${bot.username}. On your phone, open this link in Telegram and press Start (it works once, until ${new Date(expiresAt).toLocaleTimeString()}):\n\n  ${link}\n`);
  const state = telegramState(dataFolder);
  let spent = false;
  for (const giveUp = Date.parse(expiresAt); Date.now() < giveUp && !channel.paired(); ) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    // Too many wrong codes were sent to the bot: the code is spent, and waiting longer won't help.
    if (!channel.paired() && (await state.pairing()) === null) {
      spent = true;
      break;
    }
  }
  await channel.stop();
  console.log(channel.paired() ? "Paired. Run \"surehand run\", then message your bot." : spent ? 'Someone sent the bot wrong codes, so this one was canceled. Run "surehand telegram connect" again for a new one.' : 'The link expired before it was used. Run "surehand telegram connect" again for a new one.');
}

/** The model's credential, from the keychain; plain words when it's missing. */
async function credentialFor(settings: Settings, secrets: SecretStore): Promise<RouteCredential> {
  const credential = await credentialFrom(settings, secrets);
  if (!("missing" in credential)) return credential;
  if (credential.missing === "chatgpt_sign_in") throw new Error("Signing in with ChatGPT isn't in the command yet; pick a route with a key, or a local model");
  throw new Error(`There's no key for ${settings.route} yet: run "surehand setup" to add one`);
}

async function run(): Promise<void> {
  const dataFolder = defaultDataFolder();
  const settings = await readSettings(dataFolder);
  if (!settings) throw new Error('Run "surehand setup" first');
  const secrets = macKeychain();
  const token = await secrets.get(secretNames.telegramToken);
  if (!token) throw new Error('Telegram isn\'t set up yet: run "surehand telegram connect"');
  const onProblem = (text: string) => console.error(text);
  const surehand = await startSurehand({ dataFolder, settings, credential: await credentialFor(settings, secrets), channels: [telegramChannelMaker({ dataFolder, token, attachments: { toolsFolder: settings.toolsFolder, timeZone: settings.timeZone }, onProblem })], onProblem });
  console.log("hubnx Agent is running. Message your bot on Telegram; press Ctrl-C here to stop.");
  await new Promise<void>((resolve) => {
    const stop = () => resolve();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  console.log("Stopping…");
  await surehand.stop();
}

async function status(): Promise<void> {
  const dataFolder = defaultDataFolder();
  const settings = await readSettings(dataFolder);
  if (!settings) return console.log('Not set up yet: run "surehand setup".');
  const owner = await telegramState(dataFolder).owner();
  const spent = await fileSpendLedger(dataFolder, { timeZone: () => settings.timeZone }).spentInMonth(new Date());
  const store = scheduleStore(dataFolder);
  let active = 0;
  for (const id of await store.ids()) if ((await store.state(id))?.status === "active") active++;
  console.log([`Model: ${settings.route}, ${settings.model}`, `Spent this month: $${spent.toFixed(2)} of $${settings.monthlyCapUsd.toFixed(2)}`, `Telegram: ${owner ? "paired" : 'not paired (run "surehand telegram connect")'}`, `Schedules running: ${active}`, `hubnx Agent's folder: ${settings.toolsFolder}`].join("\n"));
}

async function importCommand(args: readonly string[]): Promise<void> {
  const dataFolder = defaultDataFolder();
  const settings = await readSettings(dataFolder);
  if (!settings) throw new Error('Run "surehand setup" first');
  const context = { dataFolder, settings, secrets: macKeychain() };
  const [what, name] = args;
  if (what === "apply") await applyNamed(context, name);
  else if (what === "undo") await undoNamed(context, name);
  else if (what === "memory") await importMemory(context, name);
  else if (what) await importFrom(context, what, name);
  else console.log(usage);
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "setup") await setup(rest);
  else if (command === "telegram" && rest[0] === "connect") await connectTelegram();
  else if (command === "run") await run();
  else if (command === "status") await status();
  else if (command === "import") await importCommand(rest);
  else console.log(usage);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
