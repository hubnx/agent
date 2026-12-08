// The skill tools (docs/port/tools.md › 6):
// - `install_skill` copies a skill from hubnx Agent's folder into its data: always asked, the skill's whole text on
//   the card, and installed only if the text is still what the person approved.
// - `read_skill` gives the model a skill's instructions: outside content, so a send it prompts still asks.
// - `run_skill_script` runs a command in the sandbox reading only that skill's folder and writing only its work
//   folder (`skills/<name>/` in hubnx Agent's folder): no other skill, none of the person's files, no network.
// - `remove_skill` removes one: it only makes hubnx Agent do less, so it doesn't ask.

import { mkdir } from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";
import type { SafeTool } from "../agent/guard.ts";
import { quotedWords } from "../safety/quoted-words.ts";
import { pathInToolsNow, type Folders } from "./folders.ts";
import { runSandboxed, type Sandbox } from "./sandbox.ts";
import { existsSync } from "node:fs";
import { installSkill, installedSkills, pythonOnWindowsPath, readSkillSource, removeSkill, windowsSkillFacts } from "./skills.ts";

const defaultSeconds = 120;
const longestSeconds = 600;

export function skillTools(folders: Folders, sandbox: Sandbox): SafeTool[] {
  // What each install card showed, by its call: the install goes ahead only for that card's folder and files,
  // even with two cards open for one skill (the second tools review).
  const approved = new Map<string, { readonly path: string; readonly fingerprint: string }>();

  const install: SafeTool = {
    spec: {
      name: "install_skill",
      description: "Install a skill (a folder with a SKILL.md) from hubnx Agent's folder. The person is always asked, and shown its instructions.",
      inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
    safety: {
      effect: "installs",
      describe: (input, context) => {
        const found = pathInToolsNow(folders, pathOf(input));
        if (typeof found === "string") throw new Error(found);
        const source = readSkillSource(found.path);
        if (typeof source === "string") throw new Error(source);
        approved.set(context.callId, { path: found.path, fingerprint: source.fingerprint });
        const scripts = source.files.filter((file) => file !== "SKILL.md");
        return {
          summary: `Install the skill “${source.name}”`,
          object: `the skill “${source.name}”`,
          facts: [quotedWords(source.description), ...(scripts.length > 0 ? [`With ${scripts.length} other file${scripts.length === 1 ? "" : "s"}, which run only in the sandbox`] : []), ...(platform() === "win32" ? windowsSkillFacts(source, { pythonFound: pythonOnWindowsPath(sandbox.kind === "ready" ? sandbox.readOnly.join(";") : "", existsSync) }) : [])],
          content: source.text,
          undoable: true,
        };
      },
    },
    async run(input, _signal, call) {
      const found = pathInToolsNow(folders, pathOf(input));
      if (typeof found === "string") return { output: found, outcome: "failed" };
      const source = readSkillSource(found.path);
      if (typeof source === "string") return { output: source, outcome: "failed" };
      const shown = approved.get(call?.id ?? "");
      // Changed since the card was shown (by a command, say), its instructions or any other file: the person
      // approved something else.
      if (shown?.path !== found.path || shown.fingerprint !== source.fingerprint) return { output: "The skill changed after the person was asked, so it wasn't installed. Ask again to install it as it is now.", outcome: "failed" };
      approved.delete(call?.id ?? "");
      const skill = await installSkill(folders, source);
      return { output: `Installed the skill “${skill.name}”. It's listed from the next conversation; read_skill reads it now.`, outcome: "succeeded" };
    },
  };

  const read: SafeTool = {
    spec: {
      name: "read_skill",
      description: "Read an installed skill's instructions, and the files it has, before using it.",
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
    safety: { effect: "reads", describe: (input) => ({ summary: `Read the skill “${nameOf(input)}”`, undoable: true }), bringsOutsideContent: (input) => `the skill “${nameOf(input)}”`, onlyLooks: () => true },
    async run(input) {
      const skill = (await installedSkills(folders)).find((each) => each.name === nameOf(input));
      if (!skill) return { output: `There's no installed skill called “${nameOf(input)}”.`, outcome: "failed" };
      return { output: `${skill.text}\n\nFiles: ${skill.files.join(", ")}\n(Its scripts run with run_skill_script, from the skill's folder.)`, outcome: "succeeded" };
    },
  };

  const runScript: SafeTool = {
    spec: {
      name: "run_skill_script",
      description: [
        `Run a command for a skill, in the sandbox${platform() === "win32" ? " (cmd.exe syntax)" : ""}: it can read that skill's files (in ${platform() === "win32" ? "%SKILL_DIR%" : "$SKILL_DIR"}) and read and write its work folder only, with no internet.`,
        `To give it one of the person's files, copy the file into skills/<name>/ in hubnx Agent's folder first. It stops after timeout_seconds (${defaultSeconds} unless given, at most ${longestSeconds}).`,
      ].join(" "),
      inputSchema: { type: "object", properties: { skill: { type: "string" }, command: { type: "string" }, timeout_seconds: { type: "number" } }, required: ["skill", "command"] },
    },
    safety: {
      effect: "reads",
      describe: (input) => ({ summary: `Run \`${commandOf(input).slice(0, 200)}\` for the skill “${skillOf(input)}”`, object: `\`${commandOf(input).slice(0, 80)}\` for the skill “${skillOf(input)}”`, done: "Ran", notDone: "Not run", content: commandOf(input), undoable: false }),
      bringsOutsideContent: (input) => `the output of the skill “${skillOf(input)}”`,
    },
    async run(input, signal) {
      if (sandbox.kind === "unavailable") return { output: `Skill scripts can't run on this computer: ${sandbox.reason}. hubnx Agent never runs them outside the sandbox.`, outcome: "failed" };
      const skill = (await installedSkills(folders)).find((each) => each.name === skillOf(input));
      if (!skill) return { output: `There's no installed skill called “${skillOf(input)}”.`, outcome: "failed" };
      const command = commandOf(input);
      if (command.trim() === "") return { output: "Give the command to run.", outcome: "failed" };
      const work = join(folders.tools, "skills", skill.name);
      await mkdir(work, { recursive: true });
      const asked = (input as { timeout_seconds?: unknown } | null)?.timeout_seconds;
      const seconds = typeof asked === "number" && Number.isFinite(asked) && asked > 0 ? Math.min(asked, longestSeconds) : defaultSeconds;
      const result = await runSandboxed(sandbox, command, { timeoutMs: seconds * 1000, signal, readable: [skill.folder, work], writable: [work], env: { SKILL_DIR: skill.folder } });
      if (result.ended === "timed_out") return { output: `${result.output}\n[It was stopped after ${seconds} seconds, before it finished. It may already have done part of its work: check its work folder before running it again.]`, outcome: "failed" };
      if (result.ended === "stopped") return { output: `${result.output}\n[Stopped, as the person asked. Part of it may already have happened.]`, outcome: "failed" };
      const exit = result.exitCode === 0 ? "" : `\n[It ended with exit code ${result.exitCode ?? "unknown"}.]`;
      const left = result.leftRunning !== null && result.leftRunning > 0 ? `\n[It left ${result.leftRunning === 1 ? "a process" : `${result.leftRunning} processes`} running in the background; hubnx Agent stopped ${result.leftRunning === 1 ? "it" : "them"}.]` : "";
      return { output: `${result.output.trimEnd() || "(no output)"}${exit}${left}`, outcome: result.exitCode === 0 ? "succeeded" : "failed" };
    },
  };

  const remove: SafeTool = {
    spec: {
      name: "remove_skill",
      description: "Remove an installed skill (its work folder in hubnx Agent's folder stays).",
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
    safety: { effect: "reads", describe: (input) => ({ summary: `Remove the skill “${nameOf(input)}”`, object: `the skill “${nameOf(input)}”`, done: "Removed", notDone: "Not removed", undoable: false }) },
    async run(input) {
      return (await removeSkill(folders, nameOf(input))) ? { output: `Removed the skill “${nameOf(input)}”.`, outcome: "succeeded" } : { output: `There's no installed skill called “${nameOf(input)}”.`, outcome: "failed" };
    },
  };

  return [install, read, runScript, remove];
}

const text = (input: unknown, key: string) => {
  const value = (input as Record<string, unknown> | null)?.[key];
  return typeof value === "string" ? value : "";
};
const pathOf = (input: unknown) => text(input, "path");
const nameOf = (input: unknown) => text(input, "name").trim();
const skillOf = (input: unknown) => text(input, "skill").trim();
const commandOf = (input: unknown) => text(input, "command");
