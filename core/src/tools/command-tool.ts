// `run_command`: a shell command in the sandbox (sandbox.ts), in the tools folder, with no network and nothing of
// the person's environment (docs/port/tools.md › 3, 4). It never runs outside the sandbox: there's no input to
// ask for that, and when the sandbox can't start the tool says why and runs nothing. A time limit stops the
// command and everything it started, and the model is told the outcome is unknown, never that it failed.

import { platform } from "node:os";
import type { SafeTool } from "../agent/guard.ts";
import { runSandboxed, type Sandbox } from "./sandbox.ts";

const defaultSeconds = 120;
const longestSeconds = 600;

// What the shell is on each system: Windows runs commands in cmd.exe (PowerShell can't run in its sandbox, nor sh).
const shellWords =
  platform() === "win32"
    ? "Run a Windows command (cmd.exe syntax, not PowerShell or sh) in hubnx Agent's folder, inside the computer's sandbox: it can change files only in hubnx Agent's folder, can't read the person's files elsewhere, and has no internet."
    : "Run a shell command in hubnx Agent's folder, inside the computer's sandbox: it can change files only in hubnx Agent's folder, can't read the person's files elsewhere, and has no internet. Programs in hubnx Agent's folder can't be run directly: run a script with sh or python3.";

export function commandTools(sandbox: Sandbox): SafeTool[] {
  const run: SafeTool = {
    spec: {
      name: "run_command",
      description: [
        shellWords,
        `It stops after timeout_seconds (${defaultSeconds} unless given, at most ${longestSeconds}).`,
      ].join(" "),
      inputSchema: { type: "object", properties: { command: { type: "string" }, timeout_seconds: { type: "number" } }, required: ["command"] },
    },
    safety: {
      // Its folder is hubnx Agent's own, its network none, its environment empty: nothing leaves the computer.
      effect: "reads",
      describe: (input) => ({ summary: `Run \`${commandOf(input).slice(0, 200)}\``, object: `\`${commandOf(input).slice(0, 80)}\``, done: "Ran", notDone: "Not run", content: commandOf(input), undoable: false }),
      // Its output can carry words from files that came from outside (a downloaded page, an e-mail).
      bringsOutsideContent: (input) => `the output of \`${commandOf(input).slice(0, 80)}\``,
    },
    async run(input, signal) {
      const command = commandOf(input);
      if (command.trim() === "") return { output: "Give the command to run.", outcome: "failed" };
      if (sandbox.kind === "unavailable") return { output: `Commands can't run on this computer: ${sandbox.reason}. hubnx Agent never runs a command outside the sandbox.`, outcome: "failed" };
      const asked = (input as { timeout_seconds?: unknown } | null)?.timeout_seconds;
      const seconds = typeof asked === "number" && Number.isFinite(asked) && asked > 0 ? Math.min(asked, longestSeconds) : defaultSeconds;
      const result = await runSandboxed(sandbox, command, { timeoutMs: seconds * 1000, signal });
      if (result.ended === "timed_out") {
        return { output: `${result.output}\n[The command was stopped after ${seconds} seconds, before it finished. It may already have done part of its work: check what it changed before running it again.]`, outcome: "failed" };
      }
      if (result.ended === "stopped") return { output: `${result.output}\n[Stopped, as the person asked. Part of it may already have happened.]`, outcome: "failed" };
      const exit = result.exitCode === 0 ? "" : `\n[It ended with exit code ${result.exitCode ?? "unknown"}.]`;
      const left = result.leftRunning !== null && result.leftRunning > 0 ? `\n[It left ${result.leftRunning === 1 ? "a process" : `${result.leftRunning} processes`} running in the background; hubnx Agent stopped ${result.leftRunning === 1 ? "it" : "them"}. Commands run to the end, never in the background.]` : "";
      return { output: `${result.output.trimEnd() || "(no output)"}${exit}${left}`, outcome: result.exitCode === 0 ? "succeeded" : "failed" };
    },
  };
  return [run];
}

function commandOf(input: unknown): string {
  const command = (input as { command?: unknown } | null)?.command;
  return typeof command === "string" ? command : "";
}
