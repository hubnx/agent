// Where the app's parts and files are. hubnx Agent's data folder is the command's too (core/src/running/settings.ts);
// everything only the app uses goes in its `app/` folder: the window's thread (core/src/channels/app/thread.ts), the
// app's preferences, and Electron's own files (Chromium's caches and storage), kept apart in `app/electron/`.
import path from "node:path";
import { defaultDataFolder } from "@surehand/core/running";
import { checkBuild } from "./check-run.ts";

export const dataFolder = defaultDataFolder(process.env, process.platform, checkBuild ? "check_build" : "surehand");
export const appFolder = path.join(dataFolder, "app");
export const electronFolder = path.join(appFolder, "electron");

// Beside this file once built (dist/electron/), and the brand's files in the app's folder.
export const built = {
  window: path.join(__dirname, "..", "window", "index.html"),
  preload: path.join(__dirname, "preload.cjs"),
  core: path.join(__dirname, "..", "core", "main.mjs"),
  brand: path.join(__dirname, "..", "..", "brand"),
};
