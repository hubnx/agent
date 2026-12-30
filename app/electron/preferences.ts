// The app's own preferences (not hubnx Agent's settings, which the command shares): whether the person turned on
// notifications for a waiting card, and kept the computer awake for schedules. Kept as `app/preferences.json` in the
// data folder.
import { readFile } from "node:fs/promises";
import { writeWhole } from "@surehand/core/storage";
import path from "node:path";
import type { AppPreferences } from "../src/shared/protocol.ts";
import { appFolder } from "./paths.ts";

const file = path.join(appFolder, "preferences.json");
const defaults: AppPreferences = { notifications: "not_asked", awakeForSchedules: false, strongerAi: "not_offered", dailyCount: "not_asked" };

export async function readPreferences(): Promise<AppPreferences> {
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as Partial<AppPreferences>;
    return {
      notifications: saved.notifications === "on" || saved.notifications === "not_now" || saved.notifications === "ask_again" ? saved.notifications : defaults.notifications,
      awakeForSchedules: saved.awakeForSchedules === true,
      strongerAi: saved.strongerAi === "offered" ? "offered" : defaults.strongerAi,
      dailyCount: saved.dailyCount === "on" || saved.dailyCount === "off" ? saved.dailyCount : defaults.dailyCount,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`surehand_preferences_unreadable: ${String(error)}`);
    return defaults;
  }
}

export async function writePreferences(preferences: AppPreferences): Promise<void> {
  await writeWhole(file, `${JSON.stringify(preferences, null, 2)}\n`);
}
