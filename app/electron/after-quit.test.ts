// A helper that runs once hubnx Agent has quit (step 6's review, A3, A11, A12): every path quoted right for its shell.
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { afterQuitScript, cmdQuote, shellQuote } from "./after-quit.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

describe("a helper after hubnx Agent quits", () => {
  it("quotes a path with an apostrophe, a $ and spaces so the shell reads it whole (A11)", async () => {
    folder = await mkdtemp(path.join(tmpdir(), "surehand-quote-"));
    const odd = path.join(folder, "Sam's $HOME `x` folder");
    await writeFile(odd, "");
    expect(execFileSync("/bin/sh", ["-c", `[ -f ${shellQuote(odd)} ] && echo found`], { encoding: "utf8" }).trim()).toBe("found");
  });

  it("writes a batch file in UTF-8 with every % doubled, waiting with ping (A3, A12)", () => {
    const script = afterQuitScript("remove", 4242, "win32", [`rmdir /s /q ${cmdQuote("C:\\Users\\José\\100%\\hubnx Agent")}`]);
    expect(script.text.split("\r\n").slice(0, 4)).toEqual(["@echo off", "chcp 65001 >nul", ":wait", 'tasklist /FI "PID eq 4242" 2>nul | find "4242" >nul && (ping -n 2 127.0.0.1 >nul & goto wait)']);
    expect(script.text).toContain('rmdir /s /q "C:\\Users\\José\\100%%\\hubnx Agent"');
  });
});
