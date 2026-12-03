/**
 * Runs the built app for a check (screens.ts, check-app.ts) on a fresh data folder in surehand/local/app-data, never
 * the person's own: removes app processes earlier checks left, writes the settings asked for, launches through
 * Playwright, and closes it (as Quit does) on exit or Ctrl-C. A check never takes the screen from the person working at
 * this computer (decided 2026-11-17; electron/check-run.ts): the app runs hidden, and closing fails if it was ever the
 * frontmost app.
 */
import { execFile, execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import { words } from "../src/shared/words.ts";
import { appFolder, electronEnvironment, electronProgram } from "./start.ts";

export const local = path.resolve(appFolder, "..", "local");
export const dataFolder = path.join(local, "app-data");
const toolsFolder = path.join(local, "app-tools");
const run = promisify(execFile);

/** The frontmost app's name, read with `lsappinfo`, which asks for no permission; null where it can't be read. */
export function frontmostApp(): string | null {
  try {
    const front = execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim();
    return /"LSDisplayName"="([^"]*)"/.exec(execFileSync("lsappinfo", ["info", "-only", "name", front], { encoding: "utf8" }))?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * The names of the apps owning each window, from macOS's own window list (Core Graphics, through JavaScript for
 * Automation), which asks for no permission: `on_screen`, the windows on screen now, behind others or not; `all`, hidden
 * ones too. Null where it can't be read.
 */
export async function windowOwners(which: "on_screen" | "all"): Promise<string[] | null> {
  const option = which === "on_screen" ? "$.kCGWindowListOptionOnScreenOnly" : "$.kCGWindowListOptionAll";
  const script = `ObjC.import('CoreGraphics'); JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(${option}, $.kCGNullWindowID))).map((each) => each.kCGWindowOwnerName))`;
  try {
    const { stdout } = await run("osascript", ["-l", "JavaScript", "-e", script], { encoding: "utf8" });
    const names: unknown = JSON.parse(stdout);
    return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : null;
  } catch {
    return null;
  }
}

/**
 * Watches, from before a launch, for the checked app taking the screen, by the names given (the unpackaged app is
 * "Electron"; a packaged one's come from package.ts › productNames, so a rename can't blind it): becoming the frontmost
 * app, read every 300 ms, and with `windowsOnScreen` any window of it on screen, read every 2 s (for a check whose
 * window must never be drawn over the person's work: window-showing.ts). `stop` ends the watch and says what it saw,
 * nothing when the check kept to the background; and how many reads succeeded, since a watcher that can't read sees
 * nothing either.
 */
export function screenWatcher(
  names: readonly string[],
  options: { readonly windowsOnScreen: boolean; readonly readFront?: () => string | null; readonly readWindows?: () => Promise<string[] | null>; readonly every?: number },
): { readonly before: string | null; stop(): { readonly seen: string[]; readonly reads: { readonly front: number; readonly windows: number } } } {
  const readFront = options.readFront ?? frontmostApp;
  const readWindows = options.readWindows ?? (() => windowOwners("on_screen"));
  const every = options.every ?? 300;
  const before = readFront();
  const seen: string[] = [];
  const reads = { front: 0, windows: 0 };
  const saw = (what: string) => void (seen.includes(what) || seen.push(what));
  const watchingFront = setInterval(() => {
    const front = readFront();
    if (front === null) return;
    reads.front += 1;
    if (names.includes(front)) saw(`${front} was the frontmost app`);
  }, every);
  let reading = false;
  const watchingWindows = options.windowsOnScreen
    ? setInterval(() => {
        if (reading) return;
        reading = true;
        void readWindows()
          .then((owners) => {
            if (owners === null) return;
            reads.windows += 1;
            for (const name of names) if (owners.includes(name)) saw(`${name} had a window on screen`);
          })
          .catch(() => undefined) // a read that failed isn't counted, and the counts say so
          .finally(() => {
            reading = false;
          });
      }, every * 7)
    : null;
  return {
    before,
    stop() {
      clearInterval(watchingFront);
      if (watchingWindows) clearInterval(watchingWindows);
      return { seen: [...seen], reads: { ...reads } };
    },
  };
}

/** The app processes a check left running (killed, or stopped mid-way): found by the app folder they were given. */
export function leftRunning(): string[] {
  try {
    return execFileSync("pgrep", ["-f", `Electron.app/Contents/MacOS/Electron.* ${appFolder}( |$)`], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return []; // pgrep finds none
  }
}

/**
 * Another assistant's folders on this Mac are never what a check sees: each source points at a folder that isn't there
 * unless the check gives one, so the pictures and checks read the same on any computer (and never the developer's own).
 */
const noSourcesHere = Object.fromEntries(["OPENCLAW", "HERMES", "CLAUDE_CODE"].map((source) => [`SUREHAND_IMPORT_${source}_FOR_THIS_RUN`, path.join(local, "no-such-folder")]));

/**
 * No check reaches MET Norway: its forecasts are asked of a closed port on this computer unless the check serves a
 * stand-in (check-weather.ts), even on a real model that calls the weather tool (check-app.ts).
 */
const noMetHere = { SUREHAND_MET_FOR_THIS_RUN: "http://127.0.0.1:9/forecast" };

/**
 * `settings` null is a first run: nothing chosen yet. `seed` writes into the fresh data folder before the app starts
 * (a thread for the window to show); `environment` adds to the app's (a stand-in's address); `systemArguments` go to
 * the app after its folder (macOS reads `-AppleICUForce24HourTime YES` there as that process's own setting).
 */
export async function launchApp(settings: { readonly route: string; readonly model: string } | null, seed?: (data: string) => Promise<void>, environment: Record<string, string> = {}, systemArguments: readonly string[] = []): Promise<{ readonly running: ElectronApplication; readonly page: Page; close(): Promise<void> }> {
  for (const pid of leftRunning()) process.kill(Number(pid), "SIGKILL");
  await rm(dataFolder, { recursive: true, force: true });
  await rm(toolsFolder, { recursive: true, force: true });
  await mkdir(dataFolder, { recursive: true, mode: 0o700 });
  if (settings) await writeFile(path.join(dataFolder, "settings.json"), JSON.stringify({ ...settings, monthlyCapUsd: 10, timeZone: "America/Los_Angeles", toolsFolder, conversation: 1 }));
  // The daily count already asked, so its question never stands in a check's pictures; a check that tests it (its own
  // stand-in address given) gets it asked as a person would.
  if (!environment["SUREHAND_COUNT_FOR_THIS_RUN"]) {
    await mkdir(path.join(dataFolder, "app"), { recursive: true, mode: 0o700 });
    await writeFile(path.join(dataFolder, "app", "preferences.json"), `${JSON.stringify({ dailyCount: "off" })}\n`);
  }
  await seed?.(dataFolder);
  // Watched from before the launch: if the check's app is ever the frontmost one, it took the screen.
  const watcher = screenWatcher(["Electron", words.app.name], { windowsOnScreen: false });
  // Keys kept for the run alone, in every check: never this Mac's Keychain. The calendar check had none, so it kept its
  // address with Electron's safeStorage in the login Keychain, and a new Electron (a new signature) met a Keychain
  // prompt no one could see, and waited forever (2026-11-18).
  const running = await electron.launch({ executablePath: electronProgram(), args: [appFolder, ...systemArguments], env: electronEnvironment({ SUREHAND_DATA: dataFolder, SUREHAND_TOOLS: toolsFolder, SUREHAND_CHECK: "1", SUREHAND_KEYS_FOR_THIS_RUN: "1", ...noSourcesHere, ...noMetHere, ...environment }) as Record<string, string> });
  const close = async () => {
    process.off("SIGINT", interrupted);
    const { seen } = watcher.stop();
    await running.close().catch(() => undefined);
    if (seen.length > 0) throw new Error(`The check took the screen: ${seen.join("; ")} (the frontmost app was ${watcher.before ?? "unknown"}). Checks must run hidden (electron/check-run.ts).`);
  };
  const interrupted = () => void close().then(() => process.exit(130));
  process.once("SIGINT", interrupted);
  const page = await running.firstWindow();
  return { running, page, close };
}
