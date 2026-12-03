// The version before an update, kept for Go back (docs/decisions/v1-step6.md › 1): one only, compressed, in the data
// folder's app/previous (so "Delete all of hubnx Agent's data" removes it too), with the data version it read.
//
// Kept when an update has downloaded, as "next" beside the one already kept, and promoted only once the new version
// has opened: until then Go back still offers the version kept before (step 6's review, A18). Going back hands a
// helper the swap (after-quit.ts): once this copy has quit, the kept one is unpacked beside it, and only when it's
// whole does it take this one's place and open (A7: a failed unpack had left no app at all). A copy hubnx Agent doesn't
// update itself (the Store's, a .deb's) keeps none.
import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterQuitScript, cmdQuote, shellQuote, startAfterQuit, type AfterQuit } from "./after-quit.ts";
import { compareVersions, isVersion } from "../src/shared/release-notes.ts";

const run = promisify(execFile);

/** Where this copy is installed, as the swap replaces it: the Mac's .app, Windows' install folder, the AppImage file. */
export type Installed = { readonly system: "darwin"; readonly bundle: string } | { readonly system: "win32"; readonly folder: string; readonly program: string } | { readonly system: "linux"; readonly appImage: string };

/** `file`: the packed copy's name in its folder (so promoting the folder is a rename). */
export type KeptVersion = { readonly version: string; readonly dataVersion: number; readonly file: string; readonly keptAt: string; readonly installed: Installed };

export const previousFolder = (appFolder: string) => path.join(appFolder, "previous");
const nextFolder = (appFolder: string) => path.join(appFolder, "previous-next");

/** This copy's place, from the running program; null where hubnx Agent doesn't replace itself. */
export function installedHere(execPath: string, environment: NodeJS.ProcessEnv, system: NodeJS.Platform): Installed | null {
  if (system === "darwin") return { system, bundle: path.resolve(execPath, "..", "..", "..") };
  if (system === "win32") return { system, folder: path.dirname(execPath), program: execPath };
  if (system === "linux" && environment["APPIMAGE"]) return { system, appImage: environment["APPIMAGE"] };
  return null;
}

/** The command that packs this copy into `file`: ditto keeps a Mac app's signature; Windows' own tar; an AppImage is copied. */
export function packCommand(installed: Installed, file: string): readonly [string, readonly string[]] | null {
  if (installed.system === "darwin") return ["/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", installed.bundle, file]];
  if (installed.system === "win32") return [path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe"), ["-czf", file, "-C", installed.folder, "."]];
  return null;
}

/** Keeps this copy as the next version to go back to; the one kept before stays until the new version opens. */
export async function keepThisVersion(appFolder: string, version: string, dataVersion: number, installed: Installed, now = new Date()): Promise<KeptVersion> {
  const folder = nextFolder(appFolder);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = `hubnx-agent-${version}${installed.system === "darwin" ? ".zip" : installed.system === "win32" ? ".tgz" : ".AppImage"}`;
  const pack = packCommand(installed, path.join(folder, file));
  if (pack) await run(pack[0], [...pack[1]], { maxBuffer: 1024 * 1024 });
  else if (installed.system === "linux") await copyFile(installed.appImage, path.join(folder, file));
  const kept: KeptVersion = { version, dataVersion, file, keptAt: now.toISOString(), installed };
  // Written last: a "next" without its record is never promoted.
  await writeFile(path.join(folder, "previous.json"), `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
  return kept;
}

async function readKept(folder: string): Promise<(KeptVersion & { readonly path: string }) | null> {
  try {
    const kept = JSON.parse(await readFile(path.join(folder, "previous.json"), "utf8")) as KeptVersion;
    if (!isVersion(kept.version) || typeof kept.file !== "string" || !Number.isInteger(kept.dataVersion)) return null;
    return { ...kept, path: path.join(folder, path.basename(kept.file)) };
  } catch {
    return null;
  }
}

/** The version kept for Go back, with where its packed copy is. */
export async function keptVersion(appFolder: string): Promise<(KeptVersion & { readonly path: string }) | null> {
  return readKept(previousFolder(appFolder));
}

/** On a version's open: a "next" kept for an older version than this one becomes the one Go back offers. */
export async function promoteKept(appFolder: string, current: string): Promise<void> {
  const next = await readKept(nextFolder(appFolder));
  if (!next) return;
  if (compareVersions(next.version, current) >= 0) return; // not installed yet: the update this was kept for is still to come
  await rm(previousFolder(appFolder), { recursive: true, force: true });
  await rename(nextFolder(appFolder), previousFolder(appFolder));
}

/**
 * The helper's script: once this process has quit, the kept version is unpacked (or copied) beside this copy, and only
 * when that worked does it take this copy's place and open, in the background when hubnx Agent wasn't in front.
 */
export function swapScript(kept: KeptVersion & { readonly path: string }, installed: Installed, pid: number, front = true): AfterQuit {
  if (installed.system === "win32") {
    const tar = path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe");
    const staging = `${installed.folder}.going-back`;
    return afterQuitScript("go-back", pid, "win32", [
      `rmdir /s /q ${cmdQuote(staging)} 2>nul`,
      `mkdir ${cmdQuote(staging)} || exit /b 1`,
      `${cmdQuote(tar)} -xzf ${cmdQuote(kept.path)} -C ${cmdQuote(staging)} || exit /b 1`,
      `if not exist ${cmdQuote(path.join(staging, path.basename(installed.program)))} exit /b 1`,
      `rmdir /s /q ${cmdQuote(installed.folder)}`,
      `move ${cmdQuote(staging)} ${cmdQuote(installed.folder)} >nul || exit /b 1`,
      `start "" ${cmdQuote(installed.program)}`,
    ]);
  }
  if (installed.system === "darwin") {
    const staging = path.join(path.dirname(installed.bundle), `.hubnx Agent-going-back-${pid}`);
    const unpacked = path.join(staging, path.basename(installed.bundle));
    return afterQuitScript("go-back", pid, "darwin", [
      `rm -rf ${shellQuote(staging)}`,
      `mkdir -p ${shellQuote(staging)} || exit 1`,
      `/usr/bin/ditto -x -k ${shellQuote(kept.path)} ${shellQuote(staging)} || exit 1`,
      `[ -d ${shellQuote(unpacked)} ] || exit 1`,
      `rm -rf ${shellQuote(installed.bundle)} && mv ${shellQuote(unpacked)} ${shellQuote(installed.bundle)} || exit 1`,
      `rm -rf ${shellQuote(staging)}`,
      `/usr/bin/open ${front ? "" : "-g -j "}${shellQuote(installed.bundle)}`,
    ]);
  }
  // The kept AppImage goes back beside where this one was, under its own version's name, copied whole before this one goes.
  const back = path.join(path.dirname(installed.appImage), `hubnx-agent-${kept.version}-linux-x64.AppImage`);
  const part = `${back}.part`;
  return afterQuitScript("go-back", pid, "linux", [
    `cp ${shellQuote(kept.path)} ${shellQuote(part)} && chmod +x ${shellQuote(part)} && mv ${shellQuote(part)} ${shellQuote(back)} || exit 1`,
    ...(back === installed.appImage ? [] : [`rm -f ${shellQuote(installed.appImage)}`]),
    `setsid ${shellQuote(back)} >/dev/null 2>&1 &`,
  ]);
}

/** Writes the helper and starts it on its own, to run once this process has quit. */
export async function startSwap(kept: KeptVersion & { readonly path: string }, installed: Installed, pid: number, front: boolean): Promise<void> {
  await startAfterQuit(swapScript(kept, installed, pid, front));
}
