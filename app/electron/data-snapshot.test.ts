// The data kept as it was before a version changed how data is kept, and put back by Go back (docs/decisions/
// v1-step6.md › 1): nothing the person might want is ever deleted.
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareDataFolder, restoreSnapshot, snapshotFor } from "./data-snapshot.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

async function dataFolder(): Promise<string> {
  folder = await mkdtemp(path.join(tmpdir(), "surehand-data-snapshot-"));
  await mkdir(path.join(folder, "memory"), { recursive: true });
  await mkdir(path.join(folder, "app", "electron"), { recursive: true });
  await writeFile(path.join(folder, "memory", "MEMORY.md"), "Sam rides a blue bike.\n");
  await writeFile(path.join(folder, "settings.json"), "{\"v\":1}");
  await writeFile(path.join(folder, "app", "keys.json"), "{}");
  await writeFile(path.join(folder, "app", "electron", "Cache"), "chromium's");
  return folder;
}

describe("the data folder across versions", () => {
  it("is stamped alone when fresh, and snapshotted first when a version changes how data is kept", async () => {
    const data = await dataFolder();
    expect(await prepareDataFolder(data, 1, "0.1.0", null)).toBeNull();
    expect(JSON.parse(await readFile(path.join(data, "data-version.json"), "utf8"))).toEqual({ dataVersion: 1 });
    expect(await prepareDataFolder(data, 1, "0.1.1", "0.1.0")).toBeNull();
    const snapshot = await prepareDataFolder(data, 2, "0.2.0", "0.1.1", new Date("2026-11-12T10:00:00Z"));
    expect(snapshot).toMatchObject({ dataVersion: 1, appVersion: "0.1.1", takenAt: "2026-11-12T10:00:00.000Z" });
    expect(await snapshotFor(data, "0.2.0")).toMatchObject({ dataVersion: 1 });
    // Electron's caches aren't data, so they aren't copied.
    expect((await readdir(path.join(snapshot!.folder, "app"))).sort()).toEqual(["keys.json"]);
  });

  it("goes back by putting the snapshot in place, the newer data kept aside under Before going back", async () => {
    const data = await dataFolder();
    await prepareDataFolder(data, 1, "0.1.0", null);
    const snapshot = (await prepareDataFolder(data, 2, "0.2.0", "0.1.0"))!;
    await writeFile(path.join(data, "memory", "MEMORY.md"), "Sam rides a blue bike.\nSam moved to Lisbon.\n");
    const keptAside = await restoreSnapshot(data, snapshot, new Date("2026-11-19T08:00:00Z"));
    expect(path.basename(keptAside)).toBe("Before going back 2026-11-19 08-00");
    expect(await readFile(path.join(data, "memory", "MEMORY.md"), "utf8")).toBe("Sam rides a blue bike.\n");
    expect(await readFile(path.join(keptAside, "memory", "MEMORY.md"), "utf8")).toContain("Sam moved to Lisbon.");
    expect(JSON.parse(await readFile(path.join(data, "data-version.json"), "utf8"))).toEqual({ dataVersion: 1 });
    // Electron's own files stay where they are.
    expect(await readFile(path.join(data, "app", "electron", "Cache"), "utf8")).toBe("chromium's");
  });

  it("keeps the update record out of a snapshot and a restore, so a version gone back from stays skipped (A1)", async () => {
    const data = await dataFolder();
    await prepareDataFolder(data, 1, "0.1.0", null);
    await writeFile(path.join(data, "app", "updates.json"), "{\"skipped\":null}");
    const snapshot = (await prepareDataFolder(data, 2, "0.2.0", "0.1.0"))!;
    expect((await readdir(path.join(snapshot.folder, "app"))).sort()).toEqual(["keys.json"]);
    await writeFile(path.join(data, "app", "updates.json"), "{\"skipped\":\"0.2.0\"}");
    await restoreSnapshot(data, snapshot);
    expect(await readFile(path.join(data, "app", "updates.json"), "utf8")).toBe("{\"skipped\":\"0.2.0\"}");
  });

  it("goes back twice in one day into two folders, the first never touched (A2)", async () => {
    const data = await dataFolder();
    await prepareDataFolder(data, 1, "0.1.0", null);
    const snapshot = (await prepareDataFolder(data, 2, "0.2.0", "0.1.0"))!;
    const at = new Date("2026-11-19T08:00:00Z");
    const first = await restoreSnapshot(data, snapshot, at);
    await writeFile(path.join(data, "memory", "MEMORY.md"), "Changed again.\n");
    const second = await restoreSnapshot(data, snapshot, at);
    expect(path.basename(second)).toBe("Before going back 2026-11-19 08-00 (2)");
    expect(await readFile(path.join(first, "memory", "MEMORY.md"), "utf8")).toBe("Sam rides a blue bike.\n");
    expect(await readFile(path.join(second, "memory", "MEMORY.md"), "utf8")).toBe("Changed again.\n");
  });
});
