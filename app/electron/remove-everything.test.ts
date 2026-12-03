// "Delete all of hubnx Agent's data on this computer" (docs/decisions/v1-step6.md › 3): only hubnx Agent's own places, the
// folders deleted once it has quit.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deletablePlace, folderBytes, keyStoreRemoval, removalScript, systemPlaces } from "./remove-everything.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

describe("deleting all of hubnx Agent's data", () => {
  it("names only places that are hubnx Agent's own, by its app id", () => {
    for (const place of systemPlaces("darwin", "/Users/sam", {})) expect(place).toMatch(/hubnx-agent|hubnx Agent|com\.hubnx\.agent/);
    expect(systemPlaces("win32", "C:\\Users\\sam", { LOCALAPPDATA: "C:\\Users\\sam\\AppData\\Local" })).toEqual([path.join("C:\\Users\\sam\\AppData\\Local", "hubnx-agent-updater")]);
  });

  it("removes the key-store item Electron made for hubnx Agent, and none on Windows", () => {
    expect(keyStoreRemoval("darwin")).toEqual(["/usr/bin/security", ["delete-generic-password", "-s", "hubnx Agent Safe Storage"]]);
    expect(keyStoreRemoval("win32")).toBeNull();
  });

  it("deletes the folders only once this process has quit, and opens Windows' uninstaller after", () => {
    const shell = removalScript(["/data/surehand", "/home/sam/hubnx Agent"], 4242, "linux", null);
    expect(shell.text.split("\n").slice(1, 4)).toEqual(["while kill -0 4242 2>/dev/null; do sleep 0.5; done", "rm -rf '/data/surehand'", "rm -rf '/home/sam/hubnx Agent'"]);
    const windows = removalScript(["C:\\Users\\sam\\AppData\\Roaming\\hubnx Agent"], 4242, "win32", "C:\\Programs\\hubnx Agent\\Uninstall hubnx Agent.exe");
    expect(windows.text).toContain('start "" "C:\\Programs\\hubnx Agent\\Uninstall hubnx Agent.exe"');
  });

  it("never deletes the root, the home folder or one above it, or a files folder holding the data folder (A4)", () => {
    expect(deletablePlace("/home/sam/hubnx Agent", "/home/sam", "/home/sam/.local/share/surehand")).toBe(true);
    expect(deletablePlace("/home/sam", "/home/sam", null)).toBe(false);
    expect(deletablePlace("/home", "/home/sam", null)).toBe(false);
    expect(deletablePlace("/", "/home/sam", null)).toBe(false);
    expect(deletablePlace("/home/sam/.local", "/home/sam", "/home/sam/.local/share/surehand")).toBe(false);
    expect(deletablePlace("/home/samuel/hubnx Agent", "/home/sam", null)).toBe(true);
  });

  it("measures a folder's size, and says nothing for one that isn't there", async () => {
    folder = await mkdtemp(path.join(tmpdir(), "surehand-remove-"));
    await mkdir(path.join(folder, "memory"));
    await writeFile(path.join(folder, "memory", "MEMORY.md"), "x".repeat(1_000));
    expect(await folderBytes(folder)).toBe(1_000);
    expect(await folderBytes(path.join(folder, "nothing"))).toBeNull();
  });
});
