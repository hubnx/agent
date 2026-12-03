/**
 * Starts the built app. Without ELECTRON_RUN_AS_NODE, which VS Code's terminal passes on and which makes Electron
 * run as plain Node, with no app or window (Songbrew, 2026-11-02). Copied from Songbrew's scripts/start.ts.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function electronEnvironment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete environment["ELECTRON_RUN_AS_NODE"];
  return environment;
}

/** Electron's program in node_modules. */
export function electronProgram(): string {
  return createRequire(import.meta.url)("electron") as unknown as string;
}

export const appFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The app's version, from app/package.json: the one place scripts read it, so a version bump breaks no check. */
export const appVersion = (JSON.parse(readFileSync(path.join(appFolder, "package.json"), "utf8")) as { version: string }).version;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  spawn(electronProgram(), [appFolder], { env: electronEnvironment(), stdio: "inherit" }).on("exit", (code) => process.exit(code ?? 0));
}
