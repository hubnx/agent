// A check run (app/scripts/app-run.ts sets SUREHAND_CHECK): the app never takes the screen from the person working at
// this computer (decided 2026-11-17: checks run in the background, behind whatever the person is doing). Its window
// stays hidden, read and pictured by the check from the page
// itself; no Dock icon, so the frontmost app never changes; and no tray icon, notification or login item. The check
// watches the frontmost app and fails if this one ever became it.
import { existsSync } from "node:fs";
import path from "node:path";
import { app } from "electron";

/**
 * Only in a build that isn't packaged: a packaged install never takes a check's settings from its environment, which
 * any program running as the person could set (step 2's review, app 2).
 */
export const checkSettingsAllowed = !app.isPackaged;
export const checkRun = checkSettingsAllowed && process.env["SUREHAND_CHECK"] === "1";

/**
 * A packaged check build ("hubnx Agent Check", app/scripts/package.ts), marked in its resources: the only packaged copy
 * that answers a DevTools port, and it keeps out of the Dock and menu bar, so the proofs never take
 * the screen (step 6's review, P5, P11). Its marker is inside the signed bundle, never something the environment sets.
 */
export const checkBuild = app.isPackaged && existsSync(path.join(process.resourcesPath, "check-build"));

/**
 * Either kind of check: its window stays hidden and it shows no notification (window-showing.ts). The check build's
 * too since 2026-11-20: it was shown behind, which macOS may still draw above the person's windows, and a hidden window
 * would make a waiting card look unseen and notify. A person's copy is neither.
 */
export const anyCheck = checkRun || checkBuild;

// Any other packaged copy refuses a DevTools port: a program running as the person could otherwise reopen hubnx Agent
// hidden with one and press Yes on its cards (P5). Removed before anything reads it.
if (app.isPackaged && !checkBuild) for (const name of ["remote-debugging-port", "remote-debugging-pipe", "remote-allow-origins"]) app.commandLine.removeSwitch(name);

/** The settings only the app's checks set, each harmless only in a check: the stand-ins' addresses, run-only keys. */
const checkOnly = ["SUREHAND_CHECK", "SUREHAND_KEYS_FOR_THIS_RUN", "SUREHAND_CHATGPT_ISSUER", "SUREHAND_OPENAI_BASE", "SUREHAND_TELEGRAM_BASE", "SUREHAND_DISCORD_BASE", "SUREHAND_IMPORT_OPENCLAW_FOR_THIS_RUN", "SUREHAND_IMPORT_HERMES_FOR_THIS_RUN", "SUREHAND_IMPORT_CLAUDE_CODE_FOR_THIS_RUN", "SUREHAND_COPIED_FOR_THIS_RUN", "SUREHAND_TOOLS", "SUREHAND_EMAIL_SERVERS_FOR_THIS_RUN", "SUREHAND_CALDAV_FOR_THIS_RUN", "SUREHAND_MET_FOR_THIS_RUN", "SUREHAND_UPDATE_FOR_THIS_RUN", "SUREHAND_IMPORT_CHATGPT_FOR_THIS_RUN", "SUREHAND_IMPORT_MEMORY_FOR_THIS_RUN", "SUREHAND_COUNT_FOR_THIS_RUN", "SUREHAND_APPLE_CHIP_FOR_THIS_RUN", "SUREHAND_ATTACH_FOR_THIS_RUN", "SUREHAND_OPENED_FOR_THIS_RUN", "SUREHAND_NOTICES_FOR_THIS_RUN"];

// A packaged app's own process never keeps them either: its main process read SUREHAND_TOOLS for the files folder
// (step 6's review, A17). Removed as the app starts, before anything reads them.
if (!checkSettingsAllowed) for (const name of checkOnly) delete process.env[name];

/** The environment the core's process gets: a packaged install's without the checks' settings. */
export function coreEnvironment(): NodeJS.ProcessEnv {
  const environment = checkSettingsAllowed ? { ...process.env } : Object.fromEntries(Object.entries(process.env).filter(([name]) => !checkOnly.includes(name)));
  // Windows' sandbox holds two threads of Node's pool per tool server or command while it reads their output; the
  // default 4 stalled them (mxc#1709). 64 idle threads cost little and leave room for about 30 at once (step 7's
  // review, K4). Read once, as the core starts.
  if (process.platform === "win32") environment["UV_THREADPOOL_SIZE"] ??= "64";
  return environment;
}

/** Called once as the app starts: on a Mac, an accessory app, never frontmost and never in the Dock. */
export function stayInTheBackground(): void {
  if (anyCheck && process.platform === "darwin") app.setActivationPolicy("accessory");
}
