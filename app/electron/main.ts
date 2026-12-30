// hubnx Agent's app: its main process (docs/decisions/v1-app.md). It starts the core in its own process
// (core-process.ts), shows the one window (window.ts) and the menu-bar icon (menu-bar.ts), notifies about a waiting
// card while the window is closed (notifications.ts), and on quitting stops hubnx Agent in order before it ends.
import { stayAwake } from "./awake.ts";
import { awakeStatusOf } from "./awake-rule.ts";
import path from "node:path";
import { homedir } from "node:os";
import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, powerMonitor, shell } from "electron";
// The providers table alone: the email library itself stays out of the main process.
import { emailProviders } from "@surehand/core/email/providers";
import { memoryFolder } from "@surehand/core/memory";
import { assistantPicture } from "./assistant-picture.ts";
import { attachmentFiles } from "./attachment-files.ts";
import { filesFromWindow } from "../src/shared/window-files.ts";
import { isModelRoute, modelRoutes, deleteOllamaModel, ollamaModelSizes } from "@surehand/core/models";
import { dataVersion, placeShown, pulledModels, readSettings, secretNames, type QuietHours, type Status } from "@surehand/core/running";
import { ipcChannels, type AppPreferences, type AppRequest, type AppSettings, type CoreState, type FromCore, type WaitingCard, type UpdateLine, type RemovalItem, type RemovalPlan } from "../src/shared/protocol.ts";
import { coreProcess } from "./core-process.ts";
import { menuBar } from "./menu-bar.ts";
import { systemNotices } from "./notifications.ts";
import { keyStore } from "./key-store.ts";
import { appFolder, dataFolder, electronFolder } from "./paths.ts";
import { safeStorageCipher } from "./safe-storage.ts";
import { runOnlyCipher } from "./run-only-cipher.ts";
import { linuxOpenAtLogin, setLinuxOpenAtLogin } from "./login-item.ts";
import { emptyRecord, readUpdateRecord, writeUpdateRecord, type UpdateRecord } from "./update-record.ts";
import { opensBehind, overdue, restartHours, restartNow, type RestartReason } from "./update-rules.ts";
import { installUpdate, startUpdates, updateSource, type FoundUpdate, type Updates } from "./updates.ts";
import { prepareDataFolder, restoreSnapshot, snapshotFor } from "./data-snapshot.ts";
import { installedHere, keepThisVersion, keptVersion, promoteKept, startSwap } from "./previous-version.ts";
import { deletablePlace, folderBytes, keyStoreRemoval, startRemoval, systemPlaces } from "./remove-everything.ts";
import { appId } from "./app-id.ts";
import { compareVersions, RELEASE_NOTES, whatsNewOnOpen, type ReleaseNote } from "../src/shared/release-notes.ts";
import { readPreferences, writePreferences } from "./preferences.ts";
import { githubPage } from "../src/shared/pages.ts";
import { words } from "../src/shared/words.ts";
import { appWindow } from "./window.ts";
import { anyCheck, checkBuild, checkRun, checkSettingsAllowed, stayInTheBackground } from "./check-run.ts";
import { sandboxSelfTest } from "./sandbox-self-test.ts";
import { countAddressFor, countSystem, startDailyCount } from "./daily-count.ts";
import { appLog, crashDates, logConsole } from "./app-log.ts";
import { shownLogs } from "./shown-log.ts";
import { sendFeedback } from "./feedback.ts";
import { redactLog } from "./log-redaction.ts";

app.setName(words.app.name);
// Windows shows an app's notices by the id on its Start-menu entry, which the installer writes: without it said here,
// Electron makes one of its own up and the first notice can be lost. The Store's copy has its id from its package.
if (process.platform === "win32" && app.isPackaged && !process.windowsStore && !checkBuild) app.setAppUserModelId(appId);

/** Where a copy that can't update itself is sent for a new version (step 8 writes the page). */
const downloadPage = "https://agent.hubnx.com/download/";
// Electron's own files apart from hubnx Agent's (paths.ts); set before anything reads them, the instance lock included.
app.setPath("userData", electronFolder);
// Crash reports stay on this computer: kept by Electron, never uploaded, and only their dates go in "Send the log"
// (docs/decisions/v1-step8.md › Decided 3).
crashReporter.start({ uploadToServer: false });

// `--sandbox-self-test`: one command in the sandbox, what came of it printed, then quit (sandbox-self-test.ts).
if (process.argv.includes("--sandbox-self-test")) {
  // A command-line check: no Dock icon on a Mac, never the screen.
  if (process.platform === "darwin") app.dock?.hide();
  void sandboxSelfTest().then(
    (result) => {
      console.log(`surehand_sandbox_self_test ${result.said}`);
      app.exit(result.ok ? 0 : 1);
    },
    (error: unknown) => {
      console.log(`surehand_sandbox_self_test failed: ${String(error)}`);
      app.exit(1);
    },
  );
} else {
  // One hubnx Agent app: opening it again shows the window that's there.
  stayInTheBackground();
  if (app.requestSingleInstanceLock()) run();
  else app.quit();
}

function run(): void {
  let state: CoreState = { kind: "starting" };
  let status: Status = { kind: "idle" };
  // The cards waiting for the person, oldest first, for the menu bar's line per card; `quiet` as when it came.
  const waiting = new Map<string, { readonly card: WaitingCard; readonly quiet: boolean }>();
  let preferences: AppPreferences = { notifications: "not_asked", awakeForSchedules: false, strongerAi: "not_offered", dailyCount: "not_asked" };
  // The opt-in daily count (daily-count.ts): started once preferences are read; reads `preferences` at each look.
  let dailyCount: ReturnType<typeof startDailyCount> | null = null;
  const awake = stayAwake();
  const picture = assistantPicture(dataFolder);
  // A check run gives a picture and a folder to save into instead of the system's dialogs, which take the screen.
  const checkPicture = checkSettingsAllowed ? (process.env["SUREHAND_PICTURE_FOR_THIS_RUN"] ?? null) : null;
  const checkSaveFolder = checkSettingsAllowed ? (process.env["SUREHAND_SAVE_TO_FOR_THIS_RUN"] ?? null) : null;
  // A check shows no notice: it names a file that takes a line for each one a schedule would have shown.
  const checkNotices = checkSettingsAllowed ? (process.env["SUREHAND_NOTICES_FOR_THIS_RUN"] ?? null) : null;
  // A check never opens the picker or a saved file: it gives the files to pick (paths, split as PATH is), and a file that
  // records what would have been opened or shown (attachment-files.ts).
  const givenAttachments = checkSettingsAllowed ? process.env["SUREHAND_ATTACH_FOR_THIS_RUN"] : undefined;
  const attachments = attachmentFiles({
    dataFolder,
    check: anyCheck ? { files: givenAttachments ? givenAttachments.split(path.delimiter) : null, openedRecord: checkSettingsAllowed ? (process.env["SUREHAND_OPENED_FOR_THIS_RUN"] ?? null) : null } : null,
  });
  let quitting: "no" | "stopping" | "stopped" = "no";
  // Updates (docs/decisions/v1-step6.md › 1): what's found, whether the person asked to restart once work is done, the
  // record kept between runs, and the person's quiet hours and zone (read from hubnx Agent's settings, the core's file).
  let updates: Updates | null = null;
  let found: FoundUpdate | null = null;
  let restartWhenDone = false;
  let updateRecord: UpdateRecord = emptyRecord;
  let whatsNew: readonly ReleaseNote[] | null = null;
  // A check run's pretend earlier version, for Go back's question in its pictures (never a packaged copy: check-run.ts).
  let pretendPrevious: AppSettings["previous"] = null;
  let quiet: { readonly timeZone: string; readonly quietHours: QuietHours } = { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, quietHours: { from: 22, until: 7 } };

  const keys = keyStore(path.join(appFolder, "keys.json"), checkSettingsAllowed && process.env["SUREHAND_KEYS_FOR_THIS_RUN"] === "1" ? runOnlyCipher() : safeStorageCipher());
  // hubnx Agent's log for "Send the log" (app-log.ts): this process's own output and the core's.
  const log = appLog(path.join(appFolder, "logs"));
  logConsole(log);
  const core = coreProcess({
    onOutput: (text) => log.write(text),
    onMessage: onCore,
    onStarted: () => {
      onCore({ type: "state", state: { kind: "starting" } });
      window.tellState({ kind: "starting" });
      window.reconnect();
    },
    onGone: (reason) => {
      onCore({ type: "state", state: { kind: "failed", reason } });
      window.tellState({ kind: "failed", reason });
    },
  });
  const window = appWindow(core, {
    // Opened behind: a check, or a login start (macOS says so; Windows and Linux pass --background: step 6's review, P18).
    startInBackground: process.argv.includes("--background") || (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin),
    onClosed: () => {
      if (waiting.size === 0) return;
      // A card that came while the window was open is notified once the window closes on it (the review's finding 12).
      waiting.forEach(({ card, quiet }) => notifications.waiting(card, quiet));
      // Closed on a waiting card after "Not now": the next card offers notifications again (v1-screens.md › Step 1).
      if (preferences.notifications === "not_now") {
        preferences = { ...preferences, notifications: "ask_again" };
        void writePreferences(preferences).catch((error: unknown) => console.error(`surehand_preferences_unwritten: ${String(error)}`));
      }
    },
  });
  const notifications = systemNotices({
    allowed: () => preferences.notifications === "on",
    windowShown: window.shown,
    openAtWaitingCard: window.showWaitingCard,
    openConversation: () => void window.open(),
    toldCheck: checkNotices ? (notice) => appendFileSync(checkNotices, `${JSON.stringify(notice)}\n`) : null,
  });
  let bar: ReturnType<typeof menuBar> | null = null;

  function onCore(message: FromCore): void {
    if (message.type === "secret") return void answerSecret(message);
    // Only a web page, in the person's own browser: the ChatGPT sign-in. Plain http only on this computer's own
    // address (the checks' stand-in sign-in); nothing else that isn't https opens.
    if (message.type === "open_url") return void (/^(https:\/\/|http:\/\/127\.0\.0\.1:\d+\/)/i.test(message.url) ? shell.openExternal(message.url) : undefined);
    if (message.type === "schedule_said") {
      // Never asked, as when it was set up from Telegram: a reminder the person asked for turns its notice on, and macOS
      // asks them itself. After their "Not now" it stays off.
      if (preferences.notifications === "not_asked") {
        preferences = { ...preferences, notifications: "on" };
        void writePreferences(preferences).catch((error: unknown) => console.error(`surehand_preferences_unwritten: ${String(error)}`));
      }
      return notifications.said(message.said);
    }
    if (message.type === "state") state = message.state;
    else if (message.type === "status") {
      status = message.status;
      // Working or waiting on the person: the computer doesn't idle into sleep until it's done.
      awake.status(awakeStatusOf(status));
    }
    else if (message.type === "card_waiting") {
      waiting.set(message.card.cardId, { card: message.card, quiet: message.quiet });
      notifications.waiting(message.card, message.quiet);
    } else if (message.type === "card_ended") {
      waiting.delete(message.cardId);
      notifications.ended(message.cardId);
    }
    if (message.type === "state" && message.state.kind === "running") sayRestartedForSecurity();
    if (message.type === "state" && message.state.kind !== "running") {
      waiting.clear();
      // Gone, or starting again: nothing is under way, so nothing holds the computer awake (step 3's review, app 3).
      status = { kind: "idle" };
      awake.status("idle");
    }
    showBar();
    considerRestart();
  }
  const showBar = () => bar?.show(state, status, [...waiting.values()].map(({ card }) => card), barUpdate());

  /** The update line for the window (docs/decisions/v1-step6.md › 1): nothing while it downloads. */
  function updateLine(): UpdateLine {
    if (!found || found.kind === "downloading") return { kind: "none" };
    if (found.kind === "out_of_reach") return { kind: "out_of_reach", version: found.version, notes: found.notes, page: downloadPage };
    return { kind: "ready", version: found.version, notes: found.notes, security: found.security, restartWhenDone, restartHours: restartHours(quiet.quietHours) };
  }
  /** The menu bar's part: Restart to update, and the dot once an ordinary update has waited 7 days. */
  function barUpdate(): { readonly version: string; readonly busy: boolean; readonly overdue: boolean } | null {
    if (found?.kind !== "ready") return null;
    return { version: found.version, busy: status.kind !== "idle" || waiting.size > 0, overdue: overdue(updateRecord.readySince?.version === found.version ? updateRecord.readySince.at : null, new Date(), found.security ? "security" : "ordinary") };
  }
  function tellUpdate(): void {
    window.tellUpdate(updateLine());
    showBar();
  }
  /**
   * The open-source licenses this build carries (package.ts writes them beside the app's resources; a copy run from
   * the repo opens the repo's), in the system's own viewer, Chromium's notices beside them.
   */
  async function openLicenses(): Promise<void> {
    const file = app.isPackaged ? path.join(process.resourcesPath, "THIRD_PARTY_LICENSES.txt") : path.resolve(app.getAppPath(), "..", "THIRD_PARTY_LICENSES.txt");
    const problem = await shell.openPath(file);
    if (problem) {
      console.error(`surehand_licenses_unopened: ${problem}`);
      throw new Error(words.settings.licensesUnopened);
    }
  }

  /** The log last shown in "Send the log", sent exactly so. */
  const shown = shownLogs();
  /** "Send the log": the crash reports' dates, then the log's end, redacted, as the person sees it before sending. */
  async function feedbackLog(): Promise<string> {
    const crashes = crashDates(app.getPath("crashDumps"));
    const head = [`hubnx Agent ${app.getVersion()} · ${process.platform} ${process.getSystemVersion()} ${process.arch} · ${updateSource()}`, crashes.length > 0 ? `Crash reports kept on this computer: ${crashes.join(", ")}` : "No crash reports kept on this computer"];
    // The head is hubnx Agent's own facts; only the log's lines are filtered and redacted.
    return `${head.join("\n")}\n\n${redactLog(await log.tail(60_000), homedir())}`;
  }

  function keepRecord(next: UpdateRecord): void {
    updateRecord = next;
    void writeUpdateRecord(appFolder, next).catch((error: unknown) => console.error(`surehand_update_record_unwritten: ${String(error)}`));
  }

  /** Restarts into the ready update now if the rules say so (update-rules.ts): never over work. */
  function considerRestart(): void {
    const reason = restartNow({ ready: found?.kind === "ready" ? { version: found.version, security: found.security } : null, askedWhenDone: restartWhenDone, idle: state.kind !== "running" || status.kind === "idle", cardsWaiting: waiting.size, now: new Date(), timeZone: quiet.timeZone, quietHours: quiet.quietHours, restartedFor: updateRecord.securityRestart?.version ?? null, untouchedSeconds: checkRun ? Number.POSITIVE_INFINITY : powerMonitor.getSystemIdleTime() });
    if (reason) void restartIntoUpdate(reason);
  }

  /** Stops hubnx Agent's work in order, as a quit does, then hands over to the installer, which opens the new version. */
  async function restartIntoUpdate(reason: RestartReason): Promise<void> {
    if (quitting !== "no" || found?.kind !== "ready") return;
    quitting = "stopping";
    // In front when its window has the focus (the person pressed Restart there); a security restart, or one from behind,
    // opens the new version without its window (update-record.ts › restart).
    const at = new Date().toISOString();
    updateRecord = { ...updateRecord, restart: { version: found.version, front: BrowserWindow.getFocusedWindow() !== null, at } };
    // Said in the thread once the new version opens (sayRestartedForSecurity), and never made twice for one version.
    if (reason === "security") updateRecord = { ...updateRecord, securityRestart: { version: found.version, at: new Date().toISOString(), told: false }, restart: { version: found.version, front: false, at } };
    await writeUpdateRecord(appFolder, updateRecord).catch((error: unknown) => console.error(`surehand_update_record_unwritten: ${String(error)}`));
    await core.stop().catch(() => undefined);
    quitting = "stopped";
    bar?.destroy();
    // A check run's update is pretend (startUpdating): it quits where a real one would install, and says why.
    if (checkRun) {
      console.log(`surehand_update_restart reason=${reason}`);
      return app.quit();
    }
    installUpdate(found.version, updateRecord.restart?.front ?? true);
  }

  /** The kept earlier version, when it's older than this one and this copy replaces itself; and whether the data goes back too. */
  async function previousForAbout(): Promise<AppSettings["previous"]> {
    if (pretendPrevious) return pretendPrevious;
    const kept = updateSource() === "self" ? await keptVersion(appFolder) : null;
    if (!kept || compareVersions(kept.version, app.getVersion()) >= 0) return null;
    const snapshot = await snapshotFor(dataFolder, app.getVersion());
    return { version: kept.version, dataTakenAt: snapshot && snapshot.dataVersion < dataVersion ? snapshot.takenAt : null };
  }

  /**
   * Go back (docs/decisions/v1-step6.md › 1): never over work; this version never installed again; hubnx Agent stopped in
   * order; the data put back if this version changed how it's kept (what changed since kept aside); then a helper puts
   * the kept version in this one's place and opens it, once this process has quit.
   */
  async function goBack(): Promise<void> {
    if ((state.kind === "running" && status.kind !== "idle") || waiting.size > 0) throw new Error(words.updates.goBackBusy);
    const kept = updateSource() === "self" ? await keptVersion(appFolder) : null;
    const installed = installedHere(process.execPath, process.env, process.platform);
    if (!kept || !installed || compareVersions(kept.version, app.getVersion()) >= 0 || quitting !== "no") throw new Error(words.updates.nothingToGoBackTo);
    // The kept version must find its data as it kept it: this version's own snapshot if it changed the layout, or the
    // data as it is if not; never across two layouts (step 6's review, A16).
    const snapshot = await snapshotFor(dataFolder, app.getVersion());
    const dataGoesBack = snapshot !== null && snapshot.dataVersion < dataVersion;
    if ((dataGoesBack ? snapshot.dataVersion : dataVersion) !== kept.dataVersion) throw new Error(words.updates.goBackTooFar(kept.version));
    // Quitting from here, before anything is written, so no turn or restart can start in between (A13); and no update
    // downloads or installs at the quit while the kept one goes in (A6).
    quitting = "stopping";
    updates?.freeze();
    const front = BrowserWindow.getFocusedWindow() !== null;
    updateRecord = { ...updateRecord, skipped: app.getVersion(), restart: { version: kept.version, front, at: new Date().toISOString() } };
    await writeUpdateRecord(appFolder, updateRecord);
    await core.stop().catch(() => undefined);
    try {
      if (dataGoesBack) await restoreSnapshot(dataFolder, snapshot);
      await startSwap(kept, installed, process.pid, front);
    } catch (error) {
      // hubnx Agent starts again as it was, never left stopped with no way back (step 6's review, A2).
      console.error(`surehand_go_back_failed: ${String(error)}`);
      quitting = "no";
      updateRecord = { ...updateRecord, skipped: null, restart: null };
      keepRecord(updateRecord);
      core.start();
      throw new Error(words.updates.goBackFailed);
    }
    quitting = "stopped";
    bar?.destroy();
    console.log(`surehand_go_back from=${app.getVersion()} to=${kept.version} data=${snapshot ? "restored" : "kept"}`);
    app.quit();
  }

  /** What "Delete all of hubnx Agent's data" would delete, each with its size, and what stays outside (step 6 › 3). */
  async function removalPlan(): Promise<RemovalPlan> {
    const settings = await readSettings(dataFolder).catch(() => null);
    const files = settings?.toolsFolder ?? path.join(homedir(), "hubnx Agent");
    const pulled = new Set(await pulledModels(dataFolder));
    const models = ((await ollamaModelSizes()) ?? []).filter((model) => pulled.has(model.name));
    const outside = [
      ...((await keys.has(secretNames.telegramToken).catch(() => false)) ? [words.removal.telegram] : []),
      ...((await keys.has(secretNames.discordToken).catch(() => false)) ? [words.removal.discord] : []),
      ...(settings?.email ? [words.removal.email(emailProviders[settings.email.provider].title)] : []),
      ...((await keys.has(secretNames.chatgptSignIn).catch(() => false)) ? [words.removal.chatgpt] : []),
    ];
    const filesItem: RemovalItem = deletablePlace(files, homedir(), dataFolder)
      ? { id: "files", label: words.removal.files(placeShown(files)), bytes: await folderBytes(files), choice: "ticked", note: words.removal.filesNote }
      : { id: "files", label: words.removal.files(placeShown(files)), bytes: null, choice: "left_alone", note: words.removal.filesLeftAlone };
    return {
      items: [
        { id: "data", label: words.removal.data, bytes: await folderBytes(dataFolder), choice: "always", note: null },
        filesItem,
        ...models.map((model): RemovalItem => ({ id: `model:${model.name}`, label: words.removal.model(model.name), bytes: model.bytes, choice: "ticked", note: null })),
        { id: "keys", label: words.removal.keys, bytes: null, choice: "always", note: null },
      ],
      outside,
    };
  }

  /**
   * Deletes all of hubnx Agent's data on this computer, but what the person unticked: hubnx Agent stopped first; models,
   * the key-store item and Open at login now; the folders by a helper once this process quits (Electron writes into
   * its own folder while quitting). A check run never touches this computer's key store, login items or Ollama.
   */
  async function removeEverything(keep: readonly string[]): Promise<{ readonly lastStep: string }> {
    if ((state.kind === "running" && status.kind !== "idle") || waiting.size > 0) throw new Error(words.removal.busy);
    if (quitting !== "no") throw new Error(words.removal.busy);
    const plan = await removalPlan();
    const chosen = new Set(plan.items.filter((item) => item.choice === "always" || (item.choice === "ticked" && !keep.includes(item.id))).map((item) => item.id));
    const settings = await readSettings(dataFolder).catch(() => null);
    quitting = "stopping";
    updates?.freeze();
    await core.stop().catch(() => undefined);
    quitting = "stopped";
    // The helper that deletes the folders is started before anything else goes: if it can't be, nothing has (A15).
    const files = settings?.toolsFolder ?? path.join(homedir(), "hubnx Agent");
    const places = [dataFolder, ...(chosen.has("files") ? [files] : []), ...(checkRun ? [] : systemPlaces(process.platform, homedir(), process.env))].filter((place) => deletablePlace(place, homedir(), place === files ? dataFolder : null));
    const source = updateSource();
    // Windows' installer copy ends with its own uninstaller; the others say the last step.
    const uninstaller = process.platform === "win32" && source !== "microsoft_store" && source !== "repo" ? path.join(path.dirname(process.execPath), `Uninstall ${path.basename(process.execPath, ".exe")}.exe`) : null;
    await startRemoval(places, process.pid, process.platform, uninstaller);
    if (!checkRun) {
      // Each model hubnx Agent downloaded and left ticked, and every copy hubnx Agent made in Ollama (named "surehand-…").
      const inOllama = (await ollamaModelSizes()) ?? [];
      for (const model of inOllama) if (chosen.has(`model:${model.name}`) || model.name.startsWith("surehand-")) await deleteOllamaModel(model.name);
      if (process.platform === "linux") await setLinuxOpenAtLogin({ openAtLogin: false, program: "" });
      else app.setLoginItemSettings({ openAtLogin: false });
      const keyStore = keyStoreRemoval(process.platform);
      if (keyStore) await new Promise<void>((resolve) => execFile(keyStore[0], [...keyStore[1]], () => resolve()));
    }
    console.log(`surehand_remove_everything places=${places.length} files=${chosen.has("files") ? "deleted" : "kept"}`);
    const lastStep = source === "repo" ? words.removal.lastStep.repo : source === "microsoft_store" ? words.removal.lastStep.microsoft_store : process.platform === "darwin" ? words.removal.lastStep.mac : process.platform === "win32" ? words.removal.lastStep.windows : process.env["APPIMAGE"] ? words.removal.lastStep.appImage : words.removal.lastStep.deb;
    return { lastStep };
  }

  /** The person's Restart to update (the window's line, the menu bar): now if nothing runs and no card waits, else once that's so. */
  function askToRestart(): "restarting" | "when_done" {
    restartWhenDone = true;
    const busy = (state.kind === "running" && status.kind !== "idle") || waiting.size > 0;
    if (busy) tellUpdate();
    else void restartIntoUpdate("asked");
    return busy ? "when_done" : "restarting";
  }

  /** On the version a security restart installed, once hubnx Agent runs: the thread says it, once. */
  function sayRestartedForSecurity(): void {
    const made = updateRecord.securityRestart;
    if (!made || made.told || made.version !== app.getVersion()) return;
    core.restartedForSecurity(made.at);
    keepRecord({ ...updateRecord, securityRestart: { ...made, told: true } });
  }

  /** A key for the core: read, kept or removed, or why not (a refused key store says so). */
  async function answerSecret(message: Extract<FromCore, { type: "secret" }>): Promise<void> {
    try {
      if (message.op === "get") return core.answerSecret(message.call, await keys.get(message.name), null);
      if (message.op === "set") await keys.set(message.name, message.value ?? "");
      else await keys.remove(message.name);
      core.answerSecret(message.call, null, null);
    } catch (error) {
      core.answerSecret(message.call, null, error instanceof Error ? error.message : String(error));
    }
  }

  app.on("second-instance", () => window.open());
  // The Dock icon, clicked with the window closed.
  app.on("activate", () => window.open());
  // Closing the window keeps hubnx Agent running in the menu bar.
  app.on("window-all-closed", () => undefined);
  app.on("before-quit", (event) => {
    if (quitting === "stopped") return;
    event.preventDefault();
    if (quitting === "stopping") return;
    quitting = "stopping";
    // The turn under way and the schedules stop first, then what's said about them, then everything else
    // (core/src/running/start.ts): the window may already be gone, so the thread keeps it for the next start.
    void core.stop().finally(() => {
      quitting = "stopped";
      bar?.destroy();
      app.quit();
    });
  });

  ipcMain.handle(ipcChannels.preferences, () => preferences);
  ipcMain.handle(ipcChannels.update, (): UpdateLine => updateLine());

  async function startUpdating(): Promise<void> {
    // What's new once on a new version's first open; a fresh install shows none and records its version.
    const notes = updateRecord.notesFor?.version === app.getVersion() ? [...updateRecord.notesFor.notes, ...RELEASE_NOTES.filter((note) => !updateRecord.notesFor!.notes.some((kept) => kept.version === note.version))] : RELEASE_NOTES;
    const opened = whatsNewOnOpen(notes, updateRecord.lastOpened, app.getVersion());
    whatsNew = opened.notes;
    if (opened.record !== null && opened.notes.length === 0) keepRecord({ ...updateRecord, lastOpened: opened.record });
    const readQuiet = async () => {
      const settings = await readSettings(dataFolder).catch(() => null);
      if (settings) quiet = { timeZone: settings.timeZone, quietHours: settings.quietHours };
    };
    await readQuiet();
    // A check run of the unpackaged app never reaches a feed (check-run.ts); it may be given a ready update to show,
    // for the line's own checks and pictures. scripts/check-update.ts checks real updates on packaged copies.
    if (checkRun) {
      const given = process.env["SUREHAND_UPDATE_FOR_THIS_RUN"];
      if (given) {
        // `previous`: an earlier version kept (Go back offered); `whatsNew`: this version's What's new shown, as after an update.
        const pretend = JSON.parse(given) as { version: string; security: boolean; previous?: string; dataTakenAt?: string; whatsNew?: boolean };
        const notes = [{ version: pretend.version, lines: ["Cards say which email they came after.", "Updates restart only when hubnx Agent isn't working."], ...(pretend.security ? { security: true as const } : {}) }];
        if (pretend.whatsNew) whatsNew = notes;
        else {
          found = { kind: "ready", version: pretend.version, notes, security: pretend.security };
          tellUpdate();
        }
        if (pretend.previous) pretendPrevious = { version: pretend.previous, dataTakenAt: pretend.dataTakenAt ?? null };
      }
      return;
    }
    updates = startUpdates({
      skipped: () => updateRecord.skipped,
      // This version kept, for Go back, before the new one is said to be ready.
      beforeReady: async () => {
        const installed = installedHere(process.execPath, process.env, process.platform);
        if (installed) await keepThisVersion(appFolder, app.getVersion(), dataVersion, installed);
      },
      onChange: (next) => {
        found = next;
        if (next?.kind === "ready" && updateRecord.readySince?.version !== next.version) keepRecord({ ...updateRecord, readySince: { version: next.version, at: new Date().toISOString() }, notesFor: { version: next.version, notes: next.notes } });
        if (next?.kind !== "ready") restartWhenDone = false;
        tellUpdate();
        considerRestart();
      },
    });
    setInterval(() => void readQuiet().then(() => {
      showBar();
      considerRestart();
    }), 5 * 60_000);
  }
  ipcMain.handle(ipcChannels.appSettings, async (): Promise<AppSettings> => {
    // A ChatGPT plan's "key" is its sign-in, kept under its own name (step 2's review, app 4).
    const keptAs = (route: (typeof modelRoutes)[number]) => (route === "chatgpt" ? secretNames.chatgptSignIn : secretNames.modelKey(route));
    const kept = await Promise.all(modelRoutes.map(async (route) => ((await keys.has(keptAs(route))) ? [route] : [])));
    return { notifications: preferences.notifications, openAtLogin: process.platform === "linux" ? await linuxOpenAtLogin() : app.getLoginItemSettings({ args: ["--background"] }).openAtLogin, awakeForSchedules: preferences.awakeForSchedules, ownPicture: await picture.dataUrl(), keys: keys.state(), keysKept: kept.flat(), version: app.getVersion(), updateSource: updateSource(), whatsNew: whatsNew && whatsNew.length > 0 ? whatsNew : null, previous: await previousForAbout(), dailyCount: preferences.dailyCount === "on" };
  });
  ipcMain.handle(ipcChannels.app, async (_event, request: AppRequest) => {
    switch (request?.method) {
      case "open_licenses":
        return openLicenses();
      case "open_link":
        // Only web pages: a reply's link never opens a program or a file.
        if (typeof request.url === "string" && /^https?:\/\//i.test(request.url)) await shell.openExternal(request.url);
        return;
      case "notifications":
        preferences = { ...preferences, notifications: request.choice === "on" ? "on" : "not_now" };
        await writePreferences(preferences);
        if (preferences.notifications === "on") notifications.turnedOn();
        return;
      case "stronger_ai_offered": {
        const next: AppPreferences = { ...preferences, strongerAi: "offered" };
        await writePreferences(next);
        preferences = next;
        return;
      }
      case "daily_count": {
        // Kept first, then acted on: a write that fails leaves the count as it was, never counting behind a switch that
        // shows off (step 8's review, privacy 6).
        const next: AppPreferences = { ...preferences, dailyCount: request.on === true ? "on" : "off" };
        await writePreferences(next);
        preferences = next;
        if (preferences.dailyCount === "off") await dailyCount?.forget();
        else void dailyCount?.lookNow();
        return;
      }
      case "restart_core":
        await core.restart();
        return;
      case "check_updates":
        return updates ? updates.check() : { found: "not_updating" };
      case "restart_to_update":
        return askToRestart();
      case "whats_new_seen":
        whatsNew = null;
        keepRecord({ ...updateRecord, lastOpened: app.getVersion() });
        return;
      case "go_back":
        return goBack();
      case "removal_plan":
        return removalPlan();
      case "feedback_log":
        // Kept as shown: Send sends this text, never the log read again (step 8's review, privacy 1).
        return shown.show(await feedbackLog());
      case "send_feedback": {
        const log = typeof request.logToken === "string" ? shown.sent(request.logToken) : null;
        if (typeof request.logToken === "string" && log === null) return "log_not_shown";
        return sendFeedback(
          { kind: request.kind === "idea" ? "idea" : "problem", message: String(request.message ?? ""), email: String(request.email ?? ""), log, locale: app.getLocale(), theme: request.theme === "dark" ? "dark" : "light" },
          { version: app.getVersion(), platform: process.platform, osVersion: process.getSystemVersion(), arch: process.arch },
          // Only an installed copy sends for real: a copy run from the repo (development, the checks) sends dry runs.
          { dryRun: !app.isPackaged || checkBuild },
        );
      }
      case "remove_everything":
        return removeEverything(Array.isArray(request.keep) ? request.keep.filter((each): each is string => typeof each === "string") : []);
      case "quit":
        app.quit();
        return;
      case "open_at_login":
        // A check never changes this computer's login items (check-run.ts).
        if (checkRun) return;
        // Linux has no login item in Electron: the desktop's autostart file instead (login-item.ts).
        if (process.platform === "linux") await setLinuxOpenAtLogin({ openAtLogin: request.on === true, program: process.env["APPIMAGE"] || process.execPath });
        else app.setLoginItemSettings({ openAtLogin: request.on === true, args: ["--background"] });
        return;
      case "choose_picture":
        // Whether one was chosen: a dialog closed without one changes nothing (step 3's review, app 5).
        return picture.choose(BrowserWindow.getFocusedWindow(), checkPicture);
      case "save_picture":
        await picture.save(BrowserWindow.getFocusedWindow(), request.png, request.name, checkSaveFolder);
        return;
      case "choose_import_file": {
        // ChatGPT's data export, or another app's folder where it wasn't found: picked here and handed to the core,
        // never a path from the window (v1-step4.md › 4a; step 4's review, I14).
        const source = request.source;
        const folderSources: Record<string, string> = { openclaw: "OpenClaw's folder", hermes: "Hermes's folder", claude_code: "Claude Code's folder" };
        if (source !== "chatgpt" && !(source in folderSources)) throw new Error("hubnx Agent can't bring in from there.");
        const given = checkSettingsAllowed ? (process.env[source === "chatgpt" ? "SUREHAND_CHATGPT_EXPORT_FOR_THIS_RUN" : `SUREHAND_PICK_${source.toUpperCase()}_FOR_THIS_RUN`] ?? null) : null;
        const options = source === "chatgpt" ? { title: "Choose ChatGPT's data export", properties: ["openFile", "openDirectory"] as ("openFile" | "openDirectory")[], filters: [{ name: "ChatGPT's export", extensions: ["zip"] }] } : { title: `Choose ${folderSources[source]}`, properties: ["openDirectory", "showHiddenFiles"] as ("openDirectory" | "showHiddenFiles")[] };
        if (checkRun && !given) return false;
        const focused = BrowserWindow.getFocusedWindow();
        const picked = given ?? (focused ? await dialog.showOpenDialog(focused, options) : await dialog.showOpenDialog(options)).filePaths[0];
        if (!picked) return false;
        core.importFile(picked, source);
        return true;
      }
      case "copy_text": {
        if (typeof request.text !== "string" || request.text.length > 20_000) throw new Error("That can't be copied.");
        // A check never touches this computer's clipboard: what it would copy goes to a file given to that run alone.
        if (checkRun) {
          const into = process.env["SUREHAND_COPIED_FOR_THIS_RUN"];
          if (into) await writeFile(into, request.text, { mode: 0o600 });
          return;
        }
        clipboard.writeText(request.text);
        return;
      }
      case "edit_persona": {
        // SOUL.md in the person's own editor, made empty first if it isn't there; a check never opens an editor.
        const soul = path.join(memoryFolder(dataFolder), "SOUL.md");
        await mkdir(path.dirname(soul), { recursive: true });
        await writeFile(soul, "", { flag: "a" });
        if (checkRun) return;
        // No app for .md files: said, with the file shown in Finder instead (step 3's review, app 15).
        const refused = await shell.openPath(soul);
        if (refused) {
          shell.showItemInFolder(soul);
          throw new Error(`No app here opens SOUL.md (${refused}), so it's shown in Finder: open it with any text editor.`);
        }
        return;
      }
      case "awake_for_schedules":
        preferences = { ...preferences, awakeForSchedules: request.on === true };
        await writePreferences(preferences);
        awake.forSchedules(preferences.awakeForSchedules);
        return;
      case "remove_key":
        if (typeof request.route !== "string" || !isModelRoute(request.route)) throw new Error("Unknown AI");
        await keys.remove(request.route === "chatgpt" ? secretNames.chatgptSignIn : secretNames.modelKey(request.route));
        // Started again, it says what's missing, and Settings offers to add it.
        await core.restart();
        return;
      case "choose_attachments":
        return attachments.choose(BrowserWindow.getFocusedWindow(), Number.isInteger(request.room) ? request.room : 0);
      case "prepare_attachments":
        return attachments.prepare(filesFromWindow(request.files));
      case "open_attachment":
        return attachments.open({ savedPath: request.savedPath, sha256: request.sha256 });
      case "show_folder": {
        const folder = (await readSettings(dataFolder))?.toolsFolder;
        if (folder) await shell.openPath(folder);
        return;
      }
      default:
        throw new Error("Unknown request");
    }
  });

  void app.whenReady().then(async () => {
    preferences = await readPreferences();
    notifications.prepare();
    awake.forSchedules(preferences.awakeForSchedules);
    dailyCount = startDailyCount({ folder: appFolder, address: countAddressFor({ checking: checkRun || checkBuild || !app.isPackaged, standIn: process.env["SUREHAND_COUNT_FOR_THIS_RUN"] }), version: app.getVersion(), system: countSystem(process.platform), on: () => preferences.dailyCount === "on" });
    app.setAboutPanelOptions({ applicationName: words.app.name, credits: words.app.aboutCredits, copyright: words.app.copyright });
    // One ongoing conversation: starting fresh is a menu command, not a button in the window (v1-screens.md › Step 1).
    const settingsItem = { label: words.appMenu.settings, accelerator: "CmdOrCtrl+,", click: () => window.showSettings() };
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        // On a Mac, Settings sits in the app's own menu, where people look for it.
        ...(process.platform === "darwin"
          ? [{ label: words.app.name, submenu: [{ role: "about" as const }, { type: "separator" as const }, settingsItem, { type: "separator" as const }, { role: "services" as const }, { type: "separator" as const }, { role: "hide" as const }, { role: "hideOthers" as const }, { role: "unhide" as const }, { type: "separator" as const }, { role: "quit" as const }] }]
          : []),
        { role: "editMenu" },
        { label: words.appMenu.conversation, submenu: [{ label: words.appMenu.startFresh, accelerator: "CmdOrCtrl+Shift+N", click: () => core.startFresh() }, ...(process.platform === "darwin" ? [] : [{ type: "separator" as const }, settingsItem])] },
        { role: "windowMenu" },
        { role: "help", submenu: [{ label: words.appMenu.github, click: () => void shell.openExternal(githubPage) }, { type: "separator" }, { label: words.appMenu.licenses, click: () => void openLicenses() }] },
      ]),
    );
    // Before the core reads anything: the update record, and the data folder snapshotted if this version changed how
    // data is kept (data-snapshot.ts). A failure is said and logged; hubnx Agent still starts.
    updateRecord = await readUpdateRecord(appFolder);
    await promoteKept(appFolder, app.getVersion()).catch((error: unknown) => console.error(`surehand_kept_version_unpromoted: ${String(error)}`));
    // An AppImage's update and Go back rename its file: Open at login follows the program running now (step 6's review, A8).
    if (process.platform === "linux" && !checkRun && (await linuxOpenAtLogin())) await setLinuxOpenAtLogin({ openAtLogin: true, program: process.env["APPIMAGE"] || process.execPath }).catch((error: unknown) => console.error(`surehand_autostart_unrefreshed: ${String(error)}`));
    await prepareDataFolder(dataFolder, dataVersion, app.getVersion(), updateRecord.lastOpened).catch((error: unknown) => console.error(`surehand_data_snapshot_failed: ${String(error)}`));
    core.start();
    // No icon in the real menu bar during a check (check-run.ts).
    if (!anyCheck) bar = menuBar({ open: () => void window.open(), openAtWaitingCard: window.showWaitingCard, sayNo: core.answerNo, stopWork: core.stopWork, restartToUpdate: () => void askToRestart(), quit: () => app.quit() });
    showBar();
    const restarted = updateRecord.restart;
    if (restarted?.version === app.getVersion()) keepRecord({ ...updateRecord, restart: null });
    if (opensBehind(restarted, app.getVersion(), new Date())) {
      // Opened from behind (a security fix at night, Go back from a check): the menu bar only, never the person's screen.
      if (process.platform === "darwin") app.hide();
    } else window.open();
    void startUpdating();
  });
}
