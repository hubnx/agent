// The version before an update, kept for Go back, and the helper that swaps it back (docs/decisions/v1-step6.md › 1).
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installedHere, keepThisVersion, keptVersion, packCommand, promoteKept, swapScript } from "./previous-version.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

describe("the kept earlier version", () => {
  it("knows where each system's copy is installed, and keeps none where hubnx Agent doesn't replace itself", () => {
    expect(installedHere("/Applications/hubnx Agent.app/Contents/MacOS/hubnx Agent", {}, "darwin")).toEqual({ system: "darwin", bundle: "/Applications/hubnx Agent.app" });
    expect(installedHere("/home/sam/.mount_Sure/surehand", { APPIMAGE: "/home/sam/Apps/hubnx-agent-0.2.0-linux-x64.AppImage" }, "linux")).toEqual({ system: "linux", appImage: "/home/sam/Apps/hubnx-agent-0.2.0-linux-x64.AppImage" });
    expect(installedHere("/opt/hubnx Agent/surehand", {}, "linux")).toBeNull();
  });

  it("packs a Mac app with ditto, keeping its signature", () => {
    expect(packCommand({ system: "darwin", bundle: "/Applications/hubnx Agent.app" }, "/data/hubnx-agent-0.1.4.zip")).toEqual(["/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", "/Applications/hubnx Agent.app", "/data/hubnx-agent-0.1.4.zip"]]);
  });

  it("keeps the next version beside the one kept before, offered only once the update it was kept for has opened (A18)", async () => {
    folder = await mkdtemp(path.join(tmpdir(), "surehand-previous-"));
    const app = path.join(folder, "app");
    const image = path.join(folder, "hubnx-agent-0.1.4-linux-x64.AppImage");
    await writeFile(image, "0.1.4's AppImage");
    await keepThisVersion(app, "0.1.4", 1, { system: "linux", appImage: image });
    expect(await keptVersion(app)).toBeNull();
    await promoteKept(app, "0.1.4"); // still on 0.1.4: the update hasn't installed
    expect(await keptVersion(app)).toBeNull();
    await promoteKept(app, "0.2.0");
    const kept = (await keptVersion(app))!;
    expect(kept.version).toBe("0.1.4");
    expect(await readFile(kept.path, "utf8")).toBe("0.1.4's AppImage");
  });

  it("swaps the kept version in only once this process has quit, and only once it's whole beside this one (A7)", () => {
    const kept = { version: "0.1.4", dataVersion: 1, file: "hubnx-agent-0.1.4.zip", path: "/data/app/previous/hubnx-agent-0.1.4.zip", keptAt: "", installed: { system: "darwin" as const, bundle: "/Applications/hubnx Agent.app" } };
    const mac = swapScript(kept, kept.installed, 4242).text.split("\n");
    expect(mac.indexOf("/usr/bin/ditto -x -k '/data/app/previous/hubnx-agent-0.1.4.zip' '/Applications/.hubnx Agent-going-back-4242' || exit 1")).toBeLessThan(mac.findIndex((line) => line.startsWith("rm -rf '/Applications/hubnx Agent.app'")));
    expect(mac).toContain("/usr/bin/open '/Applications/hubnx Agent.app'");
    expect(swapScript(kept, kept.installed, 4242, false).text).toContain("/usr/bin/open -g -j '/Applications/hubnx Agent.app'");
    const linux = swapScript({ ...kept, path: "/data/app/previous/hubnx-agent-0.1.4.AppImage" }, { system: "linux", appImage: "/home/sam/Apps/hubnx-agent-0.2.0-linux-x64.AppImage" }, 4242).text;
    expect(linux).toContain("cp '/data/app/previous/hubnx-agent-0.1.4.AppImage' '/home/sam/Apps/hubnx-agent-0.1.4-linux-x64.AppImage.part' && chmod +x '/home/sam/Apps/hubnx-agent-0.1.4-linux-x64.AppImage.part' && mv '/home/sam/Apps/hubnx-agent-0.1.4-linux-x64.AppImage.part' '/home/sam/Apps/hubnx-agent-0.1.4-linux-x64.AppImage' || exit 1");
    const windows = swapScript({ ...kept, path: "C:\\Data\\previous\\hubnx-agent-0.1.4.tgz" }, { system: "win32", folder: "C:\\Users\\José\\AppData\\Local\\Programs\\surehand", program: "C:\\Users\\José\\AppData\\Local\\Programs\\surehand\\hubnx Agent.exe" }, 4242).text;
    expect(windows.indexOf("-xzf")).toBeLessThan(windows.indexOf('rmdir /s /q "C:\\Users\\José\\AppData\\Local\\Programs\\surehand"\r\n'));
  });
});
