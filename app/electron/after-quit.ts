// A helper that runs once this process has quit (docs/decisions/v1-step6.md): Go back's swap, Delete all's folders,
// a Mac update's reopening. One module, so quoting and waiting are written once and right (step 6's review, A3, A11,
// A12): a shell script on Mac and Linux with every path single-quoted; a batch file on Windows switched to UTF-8
// (chcp 65001: cmd reads a batch file in the OEM code page, so "José" or "张伟" in a path named the wrong folder) with
// every % doubled (cmd expands %…% even inside quotes), waiting with ping (timeout doesn't run detached, and spun).
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** A path for a POSIX shell: single-quoted, each ' written as '\'' . */
export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, "'\\''")}'`;
}

/** A path for a batch file: double-quoted (Windows paths can't hold "), each % doubled. */
export function cmdQuote(text: string): string {
  return `"${text.replace(/%/g, "%%")}"`;
}

export type AfterQuit = { readonly file: string; readonly text: string; readonly command: readonly [string, readonly string[]] };

/**
 * The script: wait for `pid` to end, then `steps`, written for this system's shell (already quoted by the caller with
 * shellQuote or cmdQuote). It deletes itself at the end.
 */
export function afterQuitScript(name: string, pid: number, system: NodeJS.Platform, steps: readonly string[]): AfterQuit {
  const stamp = `${pid}-${Date.now()}`;
  if (system === "win32") {
    const file = path.join(tmpdir(), `surehand-${name}-${stamp}.cmd`);
    const text = ["@echo off", "chcp 65001 >nul", ":wait", `tasklist /FI "PID eq ${pid}" 2>nul | find "${pid}" >nul && (ping -n 2 127.0.0.1 >nul & goto wait)`, ...steps, `del "%~f0"`, ""].join("\r\n");
    return { file, text, command: ["cmd.exe", ["/d", "/c", file]] };
  }
  const file = path.join(tmpdir(), `surehand-${name}-${stamp}.sh`);
  const text = ["#!/bin/sh", `while kill -0 ${pid} 2>/dev/null; do sleep 0.5; done`, ...steps, `rm -f ${shellQuote(file)}`, ""].join("\n");
  return { file, text, command: ["/bin/sh", [file]] };
}

/** Writes the helper and starts it on its own: it outlives this process. */
export async function startAfterQuit(script: AfterQuit): Promise<void> {
  await writeFile(script.file, script.text, { mode: 0o700 });
  spawn(script.command[0], [...script.command[1]], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}
