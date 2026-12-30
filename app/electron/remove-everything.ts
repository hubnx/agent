// "Delete all of hubnx Agent's data on this computer" (docs/decisions/v1-step6.md › 3): what it deletes and how. The
// folders go once this process has quit, by a helper it starts (Electron writes into its own folder while quitting,
// which would leave a folder behind); the key-store item and models go before, with hubnx Agent stopped. Only paths that
// are hubnx Agent's own: its data folder, its files folder if the person leaves it ticked, and the system's few places
// named after hubnx Agent's app id.
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { afterQuitScript, cmdQuote, shellQuote, startAfterQuit, type AfterQuit } from "./after-quit.ts";
import { appId } from "./app-id.ts";

/** A folder's size in bytes, walking at most `most` entries (a huge files folder is said as at least that). */
export async function folderBytes(folder: string, most = 200_000): Promise<number | null> {
  let total = 0;
  let seen = 0;
  const walk = async (place: string): Promise<void> => {
    if (seen++ > most) return;
    const stats = await lstat(place).catch(() => null);
    if (!stats) return;
    if (stats.isDirectory()) for (const entry of await readdir(place).catch(() => [] as string[])) await walk(path.join(place, entry));
    else total += stats.size;
  };
  const exists = await lstat(folder).catch(() => null);
  if (!exists) return null;
  await walk(folder);
  return total;
}

/** The system's places named after hubnx Agent alone, beside its data folder: the updater's caches, preferences, saved state. */
export function systemPlaces(system: NodeJS.Platform, home: string, environment: NodeJS.ProcessEnv): readonly string[] {
  if (system === "darwin") {
    const library = path.join(home, "Library");
    return [path.join(library, "Caches", "hubnx-agent-updater"), path.join(library, "Caches", `${appId}.ShipIt`), path.join(library, "Caches", appId), path.join(library, "HTTPStorages", appId), path.join(library, "Preferences", `${appId}.plist`), path.join(library, "Saved Application State", `${appId}.savedState`), path.join(library, "Logs", "hubnx Agent")];
  }
  if (system === "win32") return [path.join(environment["LOCALAPPDATA"] ?? path.join(home, "AppData", "Local"), "hubnx-agent-updater")];
  return [path.join(environment["XDG_CACHE_HOME"] || path.join(home, ".cache"), "hubnx-agent-updater"), path.join(environment["XDG_CONFIG_HOME"] || path.join(home, ".config"), "autostart", "hubnx-agent.desktop")];
}

/**
 * Whether a folder may be deleted whole: never the root or a drive, the home folder or one above it, nor (for the
 * files folder) one that holds the data folder. A files folder set to the home folder had been offered, ticked
 * (step 6's review, A4); the core refuses such a folder too (core/src/tools/folders.ts).
 */
export function deletablePlace(place: string, home: string, dataFolder: string | null): boolean {
  const resolved = path.resolve(place);
  if (resolved === path.parse(resolved).root) return false;
  const inside = (outer: string, inner: string) => inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : `${outer}${path.sep}`);
  if (inside(resolved, path.resolve(home))) return false;
  if (dataFolder !== null && inside(resolved, path.resolve(dataFolder))) return false;
  return true;
}

/** The command that removes the key that unlocks hubnx Agent's keys from the system's key store; none on Windows (it's in the data folder). */
export function keyStoreRemoval(system: NodeJS.Platform): readonly [string, readonly string[]] | null {
  // Electron's safeStorage names its item after the app, "<name> Safe Storage"; by that service name alone, as the
  // account name it uses has changed between versions (step 6's review, A10).
  if (system === "darwin") return ["/usr/bin/security", ["delete-generic-password", "-s", "hubnx Agent Safe Storage"]];
  if (system === "linux") return ["secret-tool", ["clear", "application", "hubnx Agent"]];
  return null;
}

/** The helper's script: once this process has quit, `places` deleted, then `then` (Windows' uninstaller) opened if given. */
export function removalScript(places: readonly string[], pid: number, system: NodeJS.Platform, then: string | null): AfterQuit {
  if (system === "win32") return afterQuitScript("remove", pid, system, [...places.map((place) => `if exist ${cmdQuote(path.join(place, "*"))} (rmdir /s /q ${cmdQuote(place)}) else (del /f /q ${cmdQuote(place)} 2>nul)`), ...(then ? [`start "" ${cmdQuote(then)}`] : [])]);
  return afterQuitScript("remove", pid, system, places.map((place) => `rm -rf ${shellQuote(place)}`));
}

/** Writes the helper and starts it on its own, to run once this process has quit. */
export async function startRemoval(places: readonly string[], pid: number, system: NodeJS.Platform, then: string | null): Promise<void> {
  await startAfterQuit(removalScript(places, pid, system, then));
}
