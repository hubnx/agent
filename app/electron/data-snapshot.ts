// The data folder kept as it was before a version changed how data is kept, and put back by Go back (docs/decisions/
// v1-step6.md › 1). Nothing is ever deleted that the person might want: going back moves what changed since into
// "Before going back <date>" in the data folder. Electron's own caches, the kept earlier version and the snapshots
// themselves are never copied.
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { openedCopiesFolder } from "@surehand/core/channels/saved-attachments";

/**
 * What's left out of a snapshot and out of what going back moves aside: Electron's caches, the kept versions, the
 * snapshots, earlier "Before going back" folders, the copies of files a chip opened (made again by each press), and the
 * update record, which goes on saying which version was gone back from (step 6's review, A1: restored from a snapshot,
 * it forgot, and the version came back).
 */
const notData = (relative: string) =>
  [path.join("app", "electron"), path.join("app", "previous"), path.join("app", "previous-next"), path.join("app", "snapshots"), path.join("app", "updates.json"), openedCopiesFolder].includes(relative) || relative.startsWith("Before going back");

export const snapshotsFolder = (dataFolder: string) => path.join(dataFolder, "app", "snapshots");

/** A snapshot's record: the data version it holds, the app version that wrote it, and when it was taken. */
export type Snapshot = { readonly folder: string; readonly dataVersion: number; readonly appVersion: string; readonly takenAt: string };

async function readVersion(dataFolder: string): Promise<number | null> {
  try {
    const saved = JSON.parse(await readFile(path.join(dataFolder, "data-version.json"), "utf8")) as { dataVersion?: unknown };
    return Number.isInteger(saved.dataVersion) ? (saved.dataVersion as number) : null;
  } catch {
    return null;
  }
}

async function writeVersion(dataFolder: string, version: number): Promise<void> {
  await mkdir(dataFolder, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dataFolder, "data-version.json"), `${JSON.stringify({ dataVersion: version })}\n`, { mode: 0o600 });
}

/**
 * The data, copied entry by entry (the snapshots live inside the folder, and a copy into itself is refused): each
 * top-level entry but what isn't data, and of the app's own folder only its data.
 */
async function copyData(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(from)) {
    if (notData(entry)) continue;
    if (entry !== "app") {
      await cp(path.join(from, entry), path.join(to, entry), { recursive: true });
      continue;
    }
    for (const inner of await readdir(path.join(from, "app"))) {
      if (notData(path.join("app", inner))) continue;
      await cp(path.join(from, "app", inner), path.join(to, "app", inner), { recursive: true });
    }
  }
}

/**
 * Before the core starts: the folder stamped with this version's data version; when it was an older one, snapshotted
 * first (the snapshot is what Go back puts back). A fresh folder, or one from before data versions, is stamped alone.
 */
export async function prepareDataFolder(dataFolder: string, current: number, appVersion: string, lastAppVersion: string | null, now = new Date()): Promise<Snapshot | null> {
  const stored = await readVersion(dataFolder);
  if (stored === null || stored >= current) {
    if (stored === null) await writeVersion(dataFolder, current);
    return null;
  }
  const folder = path.join(snapshotsFolder(dataFolder), `before-${appVersion}`);
  // Written aside and renamed once whole, so a snapshot cut short is never taken for one (step 6's review, A16).
  const part = `${folder}.part`;
  await rm(part, { recursive: true, force: true });
  await copyData(dataFolder, part);
  const snapshot: Snapshot = { folder, dataVersion: stored, appVersion: lastAppVersion ?? "an earlier version", takenAt: now.toISOString() };
  await writeFile(path.join(part, "snapshot.json"), `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
  await rm(folder, { recursive: true, force: true });
  await rename(part, folder);
  await writeVersion(dataFolder, current);
  return snapshot;
}

/** The snapshot taken when `appVersion` first opened, if one was. */
export async function snapshotFor(dataFolder: string, appVersion: string): Promise<Snapshot | null> {
  try {
    const saved = JSON.parse(await readFile(path.join(snapshotsFolder(dataFolder), `before-${appVersion}`, "snapshot.json"), "utf8")) as Snapshot;
    return Number.isInteger(saved.dataVersion) && typeof saved.takenAt === "string" ? { ...saved, folder: path.join(snapshotsFolder(dataFolder), `before-${appVersion}`) } : null;
  } catch {
    return null;
  }
}

/**
 * Going back across a change in how data is kept, with hubnx Agent stopped: what's there now moves into "Before going back
 * <date>" (never deleted), and the snapshot's copy takes its place. Returns where the newer data was kept.
 */
export async function restoreSnapshot(dataFolder: string, snapshot: Snapshot, now = new Date()): Promise<string> {
  // A folder of its own each time: a second going back the same day had failed halfway into the first's (A2).
  const named = `Before going back ${now.toISOString().slice(0, 16).replace("T", " ").replace(":", "-")}`;
  let keptAside = path.join(dataFolder, named);
  for (let count = 2; await stat(keptAside).then(() => true, () => false); count++) keptAside = path.join(dataFolder, `${named} (${count})`);
  await mkdir(keptAside, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(dataFolder)) {
    if (notData(entry) || entry === "app") continue;
    await rename(path.join(dataFolder, entry), path.join(keptAside, entry));
  }
  // The app's own folder holds what isn't data beside what is: only its data moves.
  const appFolder = path.join(dataFolder, "app");
  for (const entry of await readdir(appFolder).catch(() => [] as string[])) {
    if (notData(path.join("app", entry))) continue;
    await mkdir(path.join(keptAside, "app"), { recursive: true, mode: 0o700 });
    await rename(path.join(appFolder, entry), path.join(keptAside, "app", entry));
  }
  await cp(snapshot.folder, dataFolder, { recursive: true, filter: (source) => path.basename(source) !== "snapshot.json" });
  await writeVersion(dataFolder, snapshot.dataVersion);
  return keptAside;
}
