// hubnx Agent's settings, the command's and the app's: what it runs on and where (docs/port/telegram.md › 8). Kept as
// `settings.json` in the data folder; keys never here (the keychain holds them).

import { readFile } from "node:fs/promises";
import { writeWhole } from "../storage/index.ts";
import { homedir, platform, totalmem } from "node:os";
import { join } from "node:path";
import { localModelFor, lowestCostModel, type ModelRoute, type TokenPrices } from "../models/index.ts";
import { isTimeZone } from "../schedules/zoned.ts";
import { isCalendarSetting, type CalendarSetting } from "../calendar/tools.ts";
import { isEmailAccount } from "../email/connect.ts";
import type { EmailAccount } from "../email/mailbox.ts";
import { defaultAssistant, isAssistant, type Assistant } from "./assistant.ts";

export type Settings = {
  readonly route: ModelRoute;
  readonly model: string;
  /**
   * The model schedules and background work use, from the same company (v1-step2.md › 2d); null is the company's
   * lowest-cost one, or the conversation's own where there's no choice (a ChatGPT plan, this computer).
   */
  readonly scheduleModel: string | null;
  /** A model chosen from OpenRouter's catalog, kept with the catalog's price for the cap; null otherwise. */
  readonly catalogPrice: { readonly model: string; readonly prices: TokenPrices } | null;
  /** The month's spending cap, in dollars: no call passes it. */
  readonly monthlyCapUsd: number;
  /** The person's time zone: schedules keep it, messages carry it. */
  readonly timeZone: string;
  /** Where tools read and write, beside the data folder, never inside it. */
  readonly toolsFolder: string;
  /** Which conversation is current: `/new` starts the next. */
  readonly conversation: number;
  /** When a schedule's messages come without a sound, from and until these hours of the day; not one set for a time inside them. */
  readonly quietHours: QuietHours;
  /** The name, picture and way of talking the person chose for their assistant (running/assistant.ts). */
  readonly assistant: Assistant;
  /** The mailbox hubnx Agent reads (v1-step5.md); its app password lives in the key store, never here. */
  readonly email: EmailAccount | null;
  /** The calendar hubnx Agent reads (v1-step5.md › 5c); its address or password lives in the key store, never here. */
  readonly calendar: CalendarSetting | null;
};

export type QuietHours = { readonly from: number; readonly until: number };

/**
 * The data folder: the system's place for an app's own files (the person's own folder of shared files is the tools
 * folder). Windows' is %APPDATA% (step 6: it had been Linux's ~/.local/share there; no Windows copy existed yet).
 */
export function defaultDataFolder(environment: NodeJS.ProcessEnv = process.env, system: NodeJS.Platform = platform(), app: "surehand" | "check_build" = "surehand"): string {
  if (environment["SUREHAND_DATA"]) return environment["SUREHAND_DATA"];
  // A packaged check build ("hubnx Agent Check") keeps its own, so it never reads a real hubnx Agent's on the same computer
  // (step 6's review, P16).
  const name = app === "check_build" ? "hubnx Agent Check" : "hubnx Agent";
  if (system === "darwin") return join(homedir(), "Library", "Application Support", name);
  if (system === "win32") return join(environment["APPDATA"] || join(homedir(), "AppData", "Roaming"), name);
  return join(environment["XDG_DATA_HOME"] || join(homedir(), ".local", "share"), name.toLowerCase().replaceAll(" ", "-"));
}

export function defaultSettings(): Settings {
  return {
    route: "ollama",
    // The model this computer's memory runs well (choices.ts), as the app's chooser offers.
    model: localModelFor(totalmem()).model,
    scheduleModel: null,
    catalogPrice: null,
    monthlyCapUsd: 10,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    // SUREHAND_TOOLS, as SUREHAND_DATA for the data folder: another folder (the app's checks use their own).
    toolsFolder: process.env["SUREHAND_TOOLS"] || join(homedir(), "hubnx Agent"),
    conversation: 1,
    quietHours: { from: 22, until: 7 },
    assistant: defaultAssistant,
    email: null,
    calendar: null,
  };
}

export async function readSettings(dataFolder: string): Promise<Settings | null> {
  try {
    const saved = JSON.parse(await readFile(join(dataFolder, "settings.json"), "utf8")) as Partial<Settings>;
    const settings = { ...defaultSettings(), ...saved };
    // Hours that aren't whole hours of a day are the default's, never a quiet that never ends; an assistant that
    // doesn't read right is the default one.
    const assistant = isAssistant(settings.assistant) ? settings.assistant : defaultAssistant;
    // A zone Intl doesn't know would stop every month and every time: the computer's instead (step 3's review, core 12).
    const timeZone = typeof settings.timeZone === "string" && isTimeZone(settings.timeZone) ? settings.timeZone : defaultSettings().timeZone;
    // A mailbox that doesn't read right is none, never servers half-read.
    const email = isEmailAccount(settings.email) ? settings.email : null;
    const calendar = isCalendarSetting(settings.calendar) ? settings.calendar : null;
    return { ...settings, assistant, timeZone, email, calendar, quietHours: isQuietHours(settings.quietHours) ? settings.quietHours : defaultSettings().quietHours };
  } catch {
    return null;
  }
}

export async function writeSettings(dataFolder: string, settings: Settings): Promise<void> {
  await writeWhole(join(dataFolder, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
}

export function isQuietHours(hours: unknown): hours is QuietHours {
  const hour = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 23;
  return typeof hours === "object" && hours !== null && hour((hours as QuietHours).from) && hour((hours as QuietHours).until);
}

/** Where each secret lives in the keychain. */
export const secretNames = { modelKey: (route: ModelRoute) => `model-key-${route}`, chatgptSignIn: "chatgpt-sign-in", telegramToken: "telegram-token", discordToken: "discord-token", emailPassword: "email-password", calendarSecret: "calendar-secret" } as const;

/** The model a schedule's run uses: the one chosen for schedules, else the company's lowest-cost one, else the conversation's. */
export function scheduleModelOf(settings: Pick<Settings, "route" | "model" | "scheduleModel">): string {
  return settings.scheduleModel ?? lowestCostModel(settings.route) ?? settings.model;
}
