// Opening hubnx Agent at login, on every system (docs/decisions/v1-step6.md › Also fixed). macOS and Windows have
// Electron's login item; Linux has none (Electron's call does nothing there), so hubnx Agent writes the desktop's own
// autostart file itself, as the XDG autostart standard describes, and removes it when the person turns it off.
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** Linux's autostart file for hubnx Agent, in the folder the XDG standard names. */
export function autostartFile(environment: NodeJS.ProcessEnv = process.env): string {
  return path.join(environment["XDG_CONFIG_HOME"] || path.join(homedir(), ".config"), "autostart", "hubnx-agent.desktop");
}

/** The file's text: the program to start is the AppImage when hubnx Agent runs from one (its own path), else the installed program. */
export function autostartEntry(program: string): string {
  // A path with spaces or quotes is quoted as the Desktop Entry spec says.
  const quoted = /[\s"'\\$`]/.test(program) ? `"${program.replace(/(["\\$`])/g, "\\$1")}"` : program;
  return ["[Desktop Entry]", "Type=Application", "Name=hubnx Agent", `Exec=${quoted} --background`, "Icon=surehand", "X-GNOME-Autostart-enabled=true", "NoDisplay=false", ""].join("\n");
}

export async function linuxOpenAtLogin(file = autostartFile()): Promise<boolean> {
  return stat(file).then(() => true, () => false);
}

export async function setLinuxOpenAtLogin(choice: { readonly openAtLogin: boolean; readonly program: string }, file = autostartFile()): Promise<void> {
  if (!choice.openAtLogin) return rm(file, { force: true });
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, autostartEntry(choice.program));
}
