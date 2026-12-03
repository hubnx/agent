// Open at login on Linux, where Electron has none (docs/decisions/v1-step6.md › Also fixed).
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { autostartEntry, autostartFile, linuxOpenAtLogin, setLinuxOpenAtLogin } from "./login-item.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

describe("open at login on Linux", () => {
  it("writes the desktop's autostart file where XDG says, and removes it when turned off", async () => {
    folder = await mkdtemp(path.join(tmpdir(), "surehand-autostart-"));
    const file = autostartFile({ XDG_CONFIG_HOME: folder });
    expect(file).toBe(path.join(folder, "autostart", "hubnx-agent.desktop"));
    expect(await linuxOpenAtLogin(file)).toBe(false);
    await setLinuxOpenAtLogin({ openAtLogin: true, program: "/home/sam/Apps/hubnx-agent-0.2.0.AppImage" }, file);
    expect(await linuxOpenAtLogin(file)).toBe(true);
    expect(await readFile(file, "utf8")).toContain("Exec=/home/sam/Apps/hubnx-agent-0.2.0.AppImage --background\n");
    await setLinuxOpenAtLogin({ openAtLogin: false, program: "" }, file);
    expect(await linuxOpenAtLogin(file)).toBe(false);
  });

  it("quotes a program path with spaces, as the Desktop Entry spec asks", () => {
    expect(autostartEntry("/home/sam/My Apps/hubnx Agent.AppImage")).toContain('Exec="/home/sam/My Apps/hubnx Agent.AppImage" --background\n');
  });
});
