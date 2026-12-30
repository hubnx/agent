/**
 * hubnx Agent updates itself (docs/decisions/v1-step6.md › 1): it checks at start and every six hours, downloads a newer
 * version in the background, keeps this one first (for Go back), and then says it's ready. It installs when the person
 * restarts from the line, or at the next quit; it never restarts over work (update-rules.ts). A version the person
 * went back from is never downloaded again. A copy from the Microsoft Store is the Store's to update; a .deb's is the
 * package manager's, and one hubnx Agent can't replace without an administrator's password (a Mac copy still in its disk
 * image or in a folder the person can't write, an AppImage in such a folder) is told of the new version instead.
 * The one module that knows electron-updater; Songbrew's is the pattern.
 */
import { accessSync, constants } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { app, autoUpdater as squirrel } from "electron";
import electronUpdater, { type UpdateInfo } from "electron-updater";
import type { UpdateCheck, UpdateSource } from "../src/shared/protocol.ts";
import { afterQuitScript, shellQuote, startAfterQuit } from "./after-quit.ts";
import { downloadSignedRight } from "./update-signature.ts";
import { bringsSecurityFix, notesAfter, notesFromFeed, type ReleaseNote } from "../src/shared/release-notes.ts";

const checkEveryMs = 6 * 60 * 60 * 1000;

/** A newer version, as far as it's got: downloading, ready to install, or one this copy can only be told of. */
export type FoundUpdate = { readonly kind: "downloading" | "ready" | "out_of_reach"; readonly version: string; readonly notes: readonly ReleaseNote[]; readonly security: boolean };

/** Who updates this copy (Settings › About says so). */
export function updateSource(): UpdateSource {
  if (process.windowsStore) return "microsoft_store";
  if (!app.isPackaged) return "repo";
  if (process.platform === "linux" && !process.env["APPIMAGE"]) return "package_manager";
  return canReplaceItself() ? "self" : "out_of_reach";
}

export type Updates = {
  readonly found: () => FoundUpdate | null;
  /** A check the person asked for: the version already found, else what the feed says now. */
  readonly check: () => Promise<UpdateCheck>;
  /** Go back or Delete all has begun: nothing more downloads, and nothing installs at the quit (step 6's review, A6). */
  readonly freeze: () => void;
};

export function startUpdates(options: {
  /** A version the person went back from: never downloaded again. */
  readonly skipped: () => string | null;
  /** Before a downloaded version is said to be ready: this one kept, for Go back. A failure is logged, never in the way. */
  readonly beforeReady: (version: string) => Promise<void>;
  readonly onChange: (found: FoundUpdate | null) => void;
}): Updates {
  const source = updateSource();
  if (source === "repo" || source === "microsoft_store") return { found: () => null, check: () => Promise.resolve({ found: "not_updating" }), freeze: () => undefined };
  const { autoUpdater } = electronUpdater;
  const installable = source === "self";
  // Each version is downloaded only once it's known not to be one the person went back from; on Windows and Linux it
  // installs (at quit too) only once its signature has checked out (update-signature.ts).
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = installable && process.platform === "darwin";
  // Every update whole. A partial download that fails (electron-updater 6.8.11) closes its files while what it was still
  // writing goes on, into whatever file is opened next: the whole download that follows, its checksum already counted, or
  // one of the person's.
  autoUpdater.disableDifferentialDownload = true;
  let found: FoundUpdate | null = null;
  let frozen = false;
  /** A version's file is here, from its download's end on: being checked, or ready. */
  let arrived = false;
  const announce = (next: FoundUpdate | null) => {
    if (frozen) return;
    found = next;
    options.onChange(next);
  };
  const news = (info: UpdateInfo, kind: FoundUpdate["kind"]): FoundUpdate => {
    const notes = notesAfter(notesFromFeed(info.releaseNotes), app.getVersion());
    return { kind, version: info.version, notes, security: bringsSecurityFix(notes) };
  };
  autoUpdater.on("error", (error: Error) => {
    console.error(`surehand_update_failed: ${error.message}`);
    if (found?.kind === "downloading") announce(null); // the next check tries again
  });
  autoUpdater.on("update-available", (info: UpdateInfo) => {
    // The check under way as a version arrived can name a newer one. Fetching it would first empty the folder the file here
    // waits in, and an AppImage restarted into it then deletes itself with nothing to put in its place. The next start asks again.
    if (frozen || arrived || info.version === options.skipped()) return;
    if (!installable) return announce(news(info, "out_of_reach"));
    announce(news(info, "downloading"));
    autoUpdater.downloadUpdate().catch(() => undefined); // its failure is the error event's, logged above
  });
  const ready = (info: UpdateInfo & { readonly downloadedFile?: string }) => {
    if (frozen) return;
    arrived = true;
    void signedRight(info).catch(() => false).then(async (right) => {
      // A file whose signature doesn't verify never installs: said in the log, and the next version is waited for.
      arrived = right;
      if (!right) return console.error(`surehand_update_signature_failed version=${info.version}`);
      if (installable) autoUpdater.autoInstallOnAppQuit = true;
      await options.beforeReady(info.version).catch((error: unknown) => console.error(`surehand_previous_unkept: ${error instanceof Error ? error.message : String(error)}`));
      announce(news(info, "ready"));
    });
  };
  if (process.platform === "darwin") {
    // electron-updater has the update before Squirrel takes it in, and it installs only after Squirrel has it.
    let downloaded: UpdateInfo | null = null;
    autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
      downloaded = info;
    });
    squirrel.on("update-downloaded", () => {
      if (downloaded) ready(downloaded);
    });
  } else autoUpdater.on("update-downloaded", ready);

  // One check at a time, however many ask. A failed check (offline, the feed unreachable) is tried again at the next.
  let checking: Promise<UpdateCheck> | null = null;
  const check = (): Promise<UpdateCheck> => {
    checking ??= autoUpdater
      .checkForUpdates()
      .then(
        (result): UpdateCheck => {
          if (!result) return { found: "not_updating" };
          return found ? { found: "update" } : { found: "newest" };
        },
        (error: unknown): UpdateCheck => {
          console.error(`surehand_update_check_failed: ${error instanceof Error ? error.message : String(error)}`);
          return { found: "unreachable" };
        },
      )
      .finally(() => {
        checking = null;
      });
    return checking;
  };
  void check();
  // Not once a version is ready: electron-updater would announce it again, and on a Mac hand Squirrel the same update.
  const timer = setInterval(() => {
    if (found?.kind !== "ready") void check();
  }, checkEveryMs);
  return {
    found: () => found,
    check: () => (found ? Promise.resolve({ found: "update" }) : check()),
    freeze: () => {
      frozen = true;
      clearInterval(timer);
      autoUpdater.autoInstallOnAppQuit = false;
    },
  };
}

/**
 * Whether a downloaded version is signed with hubnx Agent's key (step 6's review, P3): on a Mac, Squirrel checks the
 * Developer ID itself; elsewhere the file's signature, published beside it, against the key in this copy's resources.
 */
async function signedRight(info: UpdateInfo & { readonly downloadedFile?: string }): Promise<boolean> {
  if (process.platform === "darwin") return true;
  const file = info.downloadedFile;
  const name = info.files.find((each) => /\.(exe|AppImage)$/.test(each.url))?.url ?? (file ? path.basename(file) : null);
  if (!file || !name) return false;
  return downloadSignedRight({
    file,
    fileName: path.basename(name),
    version: info.version,
    publicKey: await readFile(path.join(process.resourcesPath, "update-key.pem"), "utf8").catch(() => null),
    feedRecord: await readFile(path.join(process.resourcesPath, "app-update.yml"), "utf8").catch(() => null),
    fetchText: (address) => fetch(address, { signal: AbortSignal.timeout(30_000) }).then((response) => (response.ok ? response.text() : null), () => null),
  });
}

/**
 * Whether a new version can take this copy's place without an administrator's password, which Squirrel (the Mac) and
 * electron-updater's .deb installer would otherwise ask for at every update (Songbrew's review, 2026-11-04).
 */
export function canReplaceItself(): boolean {
  if (process.platform === "linux") {
    // An AppImage (its runtime names it in APPIMAGE, the folder it's mounted at in APPDIR), replaced where it is; this
    // program must run from inside APPDIR, as a copy started from another AppImage's terminal inherits its variables.
    const image = process.env["APPIMAGE"];
    const mounted = process.env["APPDIR"];
    if (!image || !mounted || !process.execPath.startsWith(mounted + path.sep)) return false;
    return writable(path.dirname(image));
  }
  if (process.platform !== "darwin") return true; // Windows installs it for the person, in their own folder
  const bundle = path.resolve(app.getPath("exe"), "..", "..", "..");
  return writable(bundle) && writable(path.dirname(bundle));
}

function writable(folder: string): boolean {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Quits and installs the downloaded version, then opens it. The caller has stopped hubnx Agent's work first. On a Mac,
 * Squirrel installs at quit and hubnx Agent reopens itself after, through macOS: in the background when it wasn't in
 * front, as Squirrel's own reopening always comes to the front (step 6's Mac check: a security restart at night, or
 * one made from behind, would take the person's screen). Elsewhere the installer opens it, and the new version's
 * start reads whether to show its window (main.ts).
 */
export function installUpdate(version: string, front: boolean): void {
  if (process.platform === "darwin") {
    const bundle = path.resolve(app.getPath("exe"), "..", "..", "..");
    // Squirrel puts the new version in place once this copy has quit: opened only when it's there (two minutes at most).
    void startAfterQuit(afterQuitScript("reopen", process.pid, "darwin", [
      `i=0; while [ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw ${shellQuote(path.join(bundle, "Contents", "Info.plist"))} 2>/dev/null)" != ${shellQuote(version)} ] && [ $i -lt 240 ]; do sleep 0.5; i=$((i+1)); done`,
      `/usr/bin/open ${front ? "" : "-g -j "}${shellQuote(bundle)}`,
    ])).catch((error: unknown) => console.error(`surehand_reopen_unscheduled: ${String(error)}`)).finally(() => app.quit());
    return;
  }
  // electron-updater opens the newer AppImage before this copy has quit: still holding the single-instance lock, this
  // copy could take it for a second launch and the newer would quit, leaving none open (Songbrew's review, 2026-11-12).
  if (process.platform === "linux") app.releaseSingleInstanceLock();
  // Silent, and opened after: Windows' installer shows no window of its own.
  electronUpdater.autoUpdater.quitAndInstall(true, true);
}
